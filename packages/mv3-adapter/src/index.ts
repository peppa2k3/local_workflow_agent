import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StepEngine, type Result, type Run, type Workflow } from '@local-workflow/engine-core';
import { contextSchema, runSchema } from '@local-workflow/engine-core/contracts';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';
import { Mv3Adapter, Transport, type Peer } from './transport.js';
import { begin, finish, suggest, validateMv3 } from './editor.js';

export { Mv3Adapter, Transport, validateMv3 };

const profileName = contextSchema.unwrap().shape.profile;
const originName = contextSchema.unwrap().shape.origin;
const probe = z.strictObject({
  profile: profileName, intentId: runSchema.unwrap().shape.intentId, origin: originName,
  frameId: z.number().int().nonnegative().default(0), tabId: z.number().int().nonnegative().optional(),
  workflow: z.unknown()
});
const start = z.strictObject({ profile: profileName, ticket: z.uuid(), approvePublish: z.boolean().default(false) });
const preview = z.strictObject({ context: contextSchema, stage: z.string().min(1).max(256) });
const recover = z.strictObject({ profile: profileName, attemptId: z.uuid() });
const stop = z.strictObject({ profile: profileName, executionId: z.uuid() });

type Prepared = {
  ticket: string; binding: Run; owner: Peer; workflow: Workflow;
  expires: number; publish: boolean; reconcile: boolean; checkpoint: string | null;
};
type Recording = {
  owner: Peer; context: Run['context']; scope: string; recordingId: string; recordUntil: number;
};
type Running = { executionId: string; controller: AbortController; intentId: string };
type Options = {
  database: string;
  origins: string[];
  visual?: boolean;
  isBusy(profile: string): boolean;
};

function deny(code: string, status = 409): never { throw Object.assign(new Error(code), { status }); }

/** Local-only operator controls. The transport never accepts a plan from the extension. */
export class Mv3Host {
  readonly transport = new Transport();
  readonly #journal: SqliteJournal;
  readonly #visual: boolean;
  readonly #origins: Set<string>;
  readonly #isBusy: Options['isBusy'];
  readonly #probing = new Set<string>();
  readonly #tickets = new Map<string, Prepared>();
  readonly #recordings = new Map<string, Recording>();
  readonly #runs = new Map<string, Running>();
  readonly #results = new Map<string, Result>();

  constructor(options: Options) {
    this.#visual = options.visual === true;
    this.#origins = new Set(options.origins);
    if (!this.#origins.size || [...this.#origins].some(origin => !originName.safeParse(origin).success)) {
      deny('invalid_v6_origins', 400);
    }
    this.#isBusy = options.isBusy;
    this.#journal = new SqliteJournal(options.database);
  }

  get origins() { return [...this.#origins]; }
  #recording(profile: string) {
    const current = this.#recordings.get(profile);
    if (current && Date.now() < current.recordUntil) return current;
    this.#recordings.delete(profile);
  }
  active(profile: string) {
    return this.#probing.has(profile) || this.#runs.has(profile) || Boolean(this.#recording(profile));
  }

  status(profile: string) {
    const run = this.#runs.get(profile);
    const recording = this.#recording(profile);
    const peer = this.transport.current(profile);
    return {
      visualEnabled: this.#visual && peer?.visualV6 === 1,
      connected: Boolean(peer), running: Boolean(run), recorderReady: peer?.recorderV6 === 1,
      recording: recording ? this.#publicRecording(recording) : null,
      executionId: run?.executionId, intentId: run?.intentId,
      recovery: run ? null : this.#journal.recovery(profile),
      pending: this.#journal.pending(profile), result: this.#results.get(profile) ?? null
    };
  }

  #available(profile: string) {
    if (this.active(profile) || this.#isBusy(profile)) deny('profile_busy');
    return this.transport.current(profile) ?? deny('bridge_unavailable');
  }

  async #probe(owner: Peer, target: { origin: string; frameId: number; scope: string; tabId: number | undefined }) {
    const { origin, frameId, scope, tabId } = target;
    const answer = await this.transport.request(owner, {
      kind: 'probe', scope, origin, frameId, ...(tabId === undefined ? {} : { tabId })
    }, AbortSignal.timeout(4500), 4000);
    const info = preview.safeParse(answer);
    if (!info.success) deny('target_unavailable');
    const { context } = info.data;
    if (context.profile !== owner.profile || context.origin !== origin || context.frameId !== frameId ||
        tabId !== undefined && context.tabId !== tabId) deny('context_changed');
    return info.data;
  }

  #publicRecording({ recordingId, recordUntil, context, scope }: Recording) {
    return { recordingId, recordUntil, context, scope };
  }

  async beginRecording(input: unknown) {
    const parsed = begin.safeParse(input);
    if (!parsed.success) deny('invalid_binding', 400);
    const { profile, origin, frameId, tabId, scope } = parsed.data;
    const owner = this.#available(profile);
    if (!owner.recorderV6) deny('recorder_unavailable');
    if (!this.#origins.has(origin)) deny('origin_not_allowed', 403);
    if (this.#journal.pending(profile)) deny('pending_intent');
    this.#tickets.delete(profile);
    this.#probing.add(profile);
    try {
      const { context } = await this.#probe(owner, { origin, frameId, tabId, scope });
      const recordingId = randomUUID(), recordUntil = Date.now() + 120_000;
      const session = { owner, context, scope, recordingId, recordUntil };
      const { profile: _, ...target } = context;
      // Keep the lock even if the start acknowledgement is lost. The listener has the same expiry.
      this.#recordings.set(profile, session);
      const started = await this.transport.request(owner, {
        kind: 'record-start', ...target, scope, recordingId, recordUntil
      }, AbortSignal.timeout(4500), 4000);
      if (started !== true) {
        this.#recordings.delete(profile);
        deny('target_unavailable');
      }
      return this.#publicRecording(session);
    } finally { this.#probing.delete(profile); }
  }

  async endRecording(input: unknown) {
    const parsed = finish.safeParse(input);
    if (!parsed.success) deny('invalid_recording', 400);
    const { profile, recordingId, discard } = parsed.data;
    const session = this.#recording(profile);
    if (!session || session.recordingId !== recordingId) deny('stale_recording');
    if (this.#probing.has(profile)) deny('profile_busy');
    const { owner, scope, context } = session;
    const { profile: _, ...target } = context;
    this.#probing.add(profile);
    try {
      const value = await this.transport.request(owner, {
        kind: 'record-stop', ...target, scope, recordingId, discard
      }, AbortSignal.timeout(4500), 4000);
      this.#recordings.delete(profile);
      if (discard) return { discarded: true };
      const workflow = suggest(scope, value);
      if (!workflow || Date.now() >= session.recordUntil) deny('invalid_recording');
      return { workflow };
    } finally { this.#probing.delete(profile); }
  }

  recover(input: unknown) {
    const parsed = recover.safeParse(input);
    if (!parsed.success) deny('invalid_checkpoint', 400);
    const { profile, attemptId } = parsed.data;
    if (this.active(profile) || this.#isBusy(profile)) deny('profile_busy');
    const recovery = this.#journal.recovery(profile);
    if (!recovery || recovery.attemptId !== attemptId) deny('stale_checkpoint');
    const saved = this.#journal.recoverPlan(profile, attemptId, this.origins);
    if (!saved) deny('checkpoint_unavailable');
    const plan = validateMv3(saved.workflow);
    if (!plan.ok || !plan.workflow.steps.some(step => step.stepId === recovery.stepId)) deny('invalid_checkpoint');
    this.#tickets.delete(profile);
    return { ...saved, ...recovery, workflow: plan.workflow };
  }

  async prepare(input: unknown) {
    const parsed = probe.safeParse(input);
    if (!parsed.success) deny('invalid_binding', 400);
    const { profile, origin, frameId, tabId, intentId } = parsed.data;
    const owner = this.#available(profile);
    this.#tickets.delete(profile);
    if (!this.#origins.has(origin)) deny('origin_not_allowed', 403);
    const plan = validateMv3(parsed.data.workflow);
    if (!plan.ok) return plan;
    const { workflow } = plan;
    const scope = workflow.steps[0]!.action.target.scope;
    const pending = this.#journal.pending(profile);
    if (pending && pending.intentId !== intentId) deny('pending_intent');
    if (!owner.visualV6 && workflow.steps.some(step => step.action.target.testId)) deny('bridge_update_required');
    if (workflow.steps.some(step => step.visualEvidence?.mode === 'required') &&
        (!this.#visual || !owner.visualV6 || frameId !== 0)) deny('visual_unavailable');
    const publish = workflow.steps.at(-1)!.action.type === 'publish';
    this.#probing.add(profile);
    try {
      const { context, stage } = await this.#probe(owner, { origin, scope, frameId, tabId });
      if (!this.#journal.compatible({ intentId, context }, workflow)) deny('intent_conflict');
      const checkpoint = this.#journal.recovery(profile);
      const ticket = randomUUID();
      const reconcile = pending !== null;
      const resumeStep = checkpoint?.intentId === intentId ? checkpoint.stepId : null;
      this.#tickets.set(profile, {
        owner, ticket, binding: { intentId, context }, workflow, publish, reconcile,
        checkpoint: checkpoint?.attemptId ?? null, expires: performance.now() + 120_000
      });
      return { ok: true, ticket, context, stage, resumeStep, publish: publish && !reconcile, reconcile };
    } finally { this.#probing.delete(profile); }
  }

  start(input: unknown) {
    const parsed = start.safeParse(input);
    if (!parsed.success) deny('invalid_start', 400);
    const { profile, ticket, approvePublish } = parsed.data;
    const peer = this.#available(profile);
    const prepared = this.#tickets.get(profile);
    if (!prepared || prepared.ticket !== ticket || performance.now() >= prepared.expires ||
        prepared.owner.clientId !== peer.clientId || prepared.owner.workerId !== peer.workerId) deny('stale_preview');
    const { binding, workflow, reconcile, publish } = prepared;
    const pending = this.#journal.pending(profile);
    if ((this.#journal.recovery(profile)?.attemptId ?? null) !== prepared.checkpoint) deny('stale_preview');
    if (reconcile ? pending?.intentId !== binding.intentId : pending !== null) deny('stale_preview');
    if (!reconcile && publish && !approvePublish) deny('approval_required', 403);
    this.#tickets.delete(profile);
    const run = { executionId: randomUUID(), controller: new AbortController(), intentId: binding.intentId };
    this.#runs.set(profile, run);
    this.#results.delete(profile);
    const engine = new StepEngine({
      adapter: new Mv3Adapter(this.transport, peer, this.#visual),
      journal: this.#journal.withRecovery(binding, workflow),
      approve: async req => !reconcile && approvePublish && req.intentId === binding.intentId &&
        req.step.stepId === workflow.steps.at(-1)?.stepId
    });
    void engine.run(workflow, binding, run.controller.signal, reconcile ? 'reconcile' : 'execute')
      .then(result => { this.#results.set(profile, result); })
      .finally(() => { this.#runs.delete(profile); });
    return { executionId: run.executionId, intentId: binding.intentId };
  }

  stop(input: unknown) {
    const parsed = stop.safeParse(input);
    if (!parsed.success) deny('invalid_stop', 400);
    const run = this.#runs.get(parsed.data.profile);
    if (!run || run.executionId !== parsed.data.executionId) deny('stale_run');
    run.controller.abort();
    return { status: 'STOP_REQUESTED' };
  }

  close() {
    for (const run of this.#runs.values()) run.controller.abort();
    this.#journal.close();
  }
}
