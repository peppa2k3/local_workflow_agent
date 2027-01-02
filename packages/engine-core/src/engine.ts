import { randomUUID } from 'node:crypto';
import { checkVisual, visualBlock } from './vision.js';
import { Budget } from './budget.js';
import {
  compileWorkflow, inspectionSchema, issuesOf, runSchema, snapshotSchema,
  type Run, type Step
} from './contracts.js';
import { checkTarget, digest, intentFingerprint, mayRetry, verifyEvidence } from './evidence.js';
import type {
  Approval, Attempt, BrowserAdapter, Journal, Phase, Reason, Request,
  Result, Status, TraceEvent
} from './ports.js';

type Decision = Pick<Result, 'status' | 'reason'>;
type Options = { adapter: BrowserAdapter; journal: Journal; approve?: Approval };
type Log = (phase: Phase, attemptId: string, visual?: TraceEvent['visual']) => void;

function decision(status: Status, reason: Reason): Decision { return { status, reason }; }

export class StepEngine {
  readonly #options: Options;
  readonly #active = new Set<string>();

  constructor(options: Options) { this.#options = { ...options }; }

  async run(input: unknown, binding: unknown, stop?: AbortSignal, mode: 'execute' | 'reconcile' = 'execute'): Promise<Result> {
    const runId = randomUUID();
    const trace: TraceEvent[] = [];
    const base = { runId, trace };
    const compiled = compileWorkflow(input);
    if (!compiled.ok) {
      return { ...base, status: 'BLOCKED', reason: 'invalid_contract', issues: compiled.issues };
    }
    const parsed = runSchema.safeParse(binding);
    if (!parsed.success) {
      return { ...base, status: 'BLOCKED', reason: 'invalid_run', issues: issuesOf(parsed.error) };
    }
    const run = parsed.data;
    const { profile } = run.context;
    if (this.#active.has(profile)) return { ...base, ...decision('BLOCKED', 'profile_busy') };
    this.#active.add(profile);
    const started = performance.now();
    try {
      const fingerprint = intentFingerprint(run.context, compiled.workflow);
      if (!this.#options.journal.bind(run.intentId, fingerprint)) {
        return { ...base, ...decision('BLOCKED', 'intent_conflict') };
      }
      let result = decision('SUCCEEDED', 'verified');
      let previousMarker: string | undefined;
      for (const step of compiled.workflow.steps) {
        const { stepId } = step;
        if (mode === 'reconcile' && !this.#options.journal.latest(run.intentId, stepId)) {
          return { ...base, stepId, ...decision('NEEDS_REVIEW', 'resume_required') };
        }
        const log: Log = (phase, attemptId, visual) => trace.push({
          stepId, attemptId, phase, ...(visual && { visual }), elapsedMs: Math.round(performance.now() - started)
        });
        result = await this.#execute(run, step, log, previousMarker, stop);
        previousMarker = step.postcondition.semanticMarker;
        if (result.status !== 'SUCCEEDED') return { ...base, ...result, stepId };
      }
      return { ...base, ...result };
    } catch {
      return { ...base, ...decision('BLOCKED', 'journal_error') };
    } finally {
      this.#active.delete(profile);
    }
  }

  async #execute(run: Run, step: Step, log: Log, previousMarker: string | undefined, stop?: AbortSignal): Promise<Decision> {
    const { journal, adapter, approve } = this.#options;
    const { intentId, context } = run;
    const { stepId, policy } = step;
    const previous = journal.latest(intentId, stepId);
    if (previous?.state === 'succeeded') {
      log('REPLAYED', previous.attemptId);
      return decision('SUCCEEDED', 'replayed_receipt');
    }
    if (previous && previous.state !== 'prepared') {
      return decision('FAILED_VERIFIED', previous.state);
    }

    const budget = new Budget(policy.deadlineMs, stop);
    const request = (attemptId: string): Request => Object.freeze({
      ...run, step, attemptId, signal: budget.signal, remainingMs: budget.remaining()
    });
    let pending: Attempt | undefined = previous;
    try {
      if (pending) {
        // A restart cannot tell which side of dispatch the crash occurred on.
        return await this.#verify(run, step, pending, 'reconcile', request, budget, log);
      }
      for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
        const attemptId = randomUUID();
        log('OBSERVE_BEFORE', attemptId);
        const inspect = async () => inspectionSchema.nullable().safeParse(
          await budget.call(() => adapter.inspect(request(attemptId))));
        let inspected = await inspect();
        let waiting = false;
        while (inspected.success && inspected.data &&
               checkTarget(run, step, inspected.data, previousMarker) === 'loading') {
          if (!waiting) log('WAIT_LOADING', attemptId);
          waiting = true;
          if (budget.remaining() <= 120) return decision('FAILED_BEFORE_DISPATCH', 'loading');
          await budget.pause(100);
          inspected = await inspect();
        }
        if (!inspected.success) return decision('BLOCKED', 'invalid_observation');
        const target = inspected.data;
        const check = target ? checkTarget(run, step, target, previousMarker) : 'target_unavailable';
        if (check === 'target_unavailable') {
          if (!mayRetry(step, attempt, check)) return decision('FAILED_BEFORE_DISPATCH', check);
          log('RETRY', attemptId);
          await budget.pause(50 * attempt);
          continue;
        }
        if (check !== 'ready') return decision('NEEDS_REVIEW', check);
        if (!target?.targetToken) return decision('BLOCKED', 'invalid_observation');
        const token = target.targetToken;
        if (target.locatedBy === 'testId') log('LOCATED_BY_TEST_ID', attemptId);
        if (step.visualEvidence) {
          const visual = await budget.call(() => checkVisual(adapter, request(attemptId), 'before'));
          log('OCR_BEFORE', attemptId, visual);
          const block = visualBlock(step.visualEvidence, visual);
          if (block) return decision('NEEDS_REVIEW', block);
        }
        if (step.action.effect === 'irreversible' &&
            (!approve || await budget.call(() => approve(request(attemptId))) !== true)) {
          return decision('BLOCKED', 'approval_required');
        }
        budget.check();
        const record = {
          intentId, stepId, attemptId, attempt,
          baselineReceipt: target.snapshot.receipt ? digest(target.snapshot.receipt.id) : null
        };
        try {
          if (!journal.prepare(record, context.profile)) return decision('BLOCKED', 'profile_busy');
        } catch { return decision('BLOCKED', 'journal_error'); }
        pending = record;
        log('PREPARED', attemptId);
        let phase: 'after' | 'reconcile' = 'after';
        try {
          const sent = await budget.call(() => {
            log('DISPATCHING', attemptId);
            return adapter.dispatch(step.visualEvidence?.mode === 'required'
              ? { ...request(attemptId), confirmVisual: true } : request(attemptId), token);
          });
          if (sent === 'not_sent') {
            log('NOT_SENT', attemptId);
            try {
              if (!journal.finish(attemptId, 'no_effect', digest([attemptId, sent]))) {
                return decision('BLOCKED', 'journal_error');
              }
            } catch { return decision('BLOCKED', 'journal_error'); }
            return decision('FAILED_BEFORE_DISPATCH', 'target_changed');
          }
          log('DISPATCHED', attemptId);
        } catch {
          // An exception or lost ACK does not establish that nothing happened.
          phase = 'reconcile';
        }
        const result = await this.#verify(run, step, record, phase, request, budget, log);
        if (result.reason !== 'no_effect' || !mayRetry(step, attempt, 'no_effect')) return result;
        pending = undefined;
        log('RETRY', attemptId);
        await budget.pause(50 * attempt);
      }
      return decision('FAILED_BEFORE_DISPATCH', 'target_unavailable');
    } catch {
      const reason = stop?.aborted ? 'cancelled'
        : budget.signal.aborted || !budget.remaining() ? 'deadline' : 'adapter_error';
      if (pending) return decision('UNKNOWN_OUTCOME', reason);
      return decision(reason === 'cancelled' ? 'CANCELLED_CONFIRMED' : 'FAILED_BEFORE_DISPATCH', reason);
    } finally {
      budget.close();
    }
  }

  async #verify(
    run: Run, step: Step, record: Attempt, phase: 'after' | 'reconcile',
    request: (attemptId: string) => Request, budget: Budget, log: Log
  ): Promise<Decision> {
    const { adapter, journal } = this.#options;
    const { attemptId } = record;
    log(phase === 'after' ? 'OBSERVE_AFTER' : 'RECONCILE_READ_ONLY', attemptId);
    let waiting = false;
    while (true) {
      let observation;
      try {
        observation = await budget.call(() => adapter.observe(request(attemptId), phase));
      } catch (error) {
        if (phase !== 'after' || budget.signal.aborted) throw error;
        phase = 'reconcile';
        log('RECONCILE_READ_ONLY', attemptId);
        continue;
      }
      const parsed = snapshotSchema.nullable().safeParse(observation);
      if (!parsed.success) return decision('UNKNOWN_OUTCOME', 'invalid_observation');
      const after = parsed.data;
      const proof = after ? verifyEvidence(run, step, record, after) : 'missing_proof';
      if (proof === 'context_changed' || proof === 'popup') return decision('NEEDS_REVIEW', proof);
      if (proof === 'loading' || proof === 'missing_proof') {
        if (proof === 'loading' && !waiting) {
          log('WAIT_LOADING', attemptId);
          waiting = true;
        }
        if (budget.remaining() <= 25) return decision('UNKNOWN_OUTCOME', proof);
        await budget.pause(25);
        continue;
      }
      if (proof === 'succeeded' && step.visualEvidence) {
        const visual = await budget.call(() => checkVisual(adapter, request(attemptId), 'after'));
        log('OCR_AFTER', attemptId, visual);
        const block = visualBlock(step.visualEvidence, visual);
        if (block) return decision('NEEDS_REVIEW', block);
        // OCR can outlive the DOM it sampled. Re-read the same proof before committing.
        const fresh = snapshotSchema.nullable().safeParse(await budget.call(() => adapter.observe(
          visual.status === 'match' ? { ...request(attemptId), confirmVisual: true } : request(attemptId), phase)));
        if (!fresh.success || !fresh.data) return decision('UNKNOWN_OUTCOME', 'invalid_observation');
        const finalProof = verifyEvidence(run, step, record, fresh.data);
        if (finalProof === 'context_changed' || finalProof === 'popup') return decision('NEEDS_REVIEW', finalProof);
        if (finalProof !== 'succeeded' || digest(fresh.data.receipt ?? null) !== digest(after?.receipt ?? null)) {
          return decision('UNKNOWN_OUTCOME', 'missing_proof');
        }
      }
      try {
        if (!journal.finish(attemptId, proof, digest(after))) {
          return decision('UNKNOWN_OUTCOME', 'journal_error');
        }
      } catch { return decision('UNKNOWN_OUTCOME', 'journal_error'); }
      log('COMMITTED', attemptId);
      return proof === 'succeeded'
        ? decision('SUCCEEDED', 'verified') : decision('FAILED_VERIFIED', proof);
    }
  }
}
