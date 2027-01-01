import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StepEngine, compileWorkflow, type Result, type Run, type Workflow } from '@local-workflow/engine-core';
import { contextSchema, runSchema } from '@local-workflow/engine-core/contracts';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';
import { Mv3Adapter, Transport, type Peer } from './transport.js';

export { Mv3Adapter, Transport };

const profileName = contextSchema.unwrap().shape.profile;
const originName = contextSchema.unwrap().shape.origin;
const probe = z.strictObject({
  profile: profileName, intentId: runSchema.unwrap().shape.intentId, origin: originName,
  frameId: z.number().int().nonnegative().default(0), tabId: z.number().int().nonnegative().optional(),
  workflow: z.unknown()
});
const start = z.strictObject({ profile: profileName, ticket: z.uuid(), approvePublish: z.boolean().default(false) });
const preview = z.strictObject({ context: contextSchema, stage: z.string().min(1).max(256) });
const stop = z.strictObject({ profile: profileName, executionId: z.uuid() });

type Prepared = {
  ticket: string; binding: Run; owner: Peer; workflow: Workflow;
  expires: number; publish: boolean; reconcile: boolean;
};
type Running = { executionId: string; controller: AbortController; intentId: string };
type Options = {
  database: string;
  origins: string[];
  isBusy(profile: string): boolean;
};

function deny(code: string, status = 409): never { throw Object.assign(new Error(code), { status }); }

/** Local-only operator controls. The transport never accepts a plan from the extension. */
export class Mv3Host {
  readonly transport = new Transport();
  readonly #journal: SqliteJournal;
  readonly #origins: Set<string>;
  readonly #isBusy: Options['isBusy'];
  readonly #probing = new Set<string>();
  readonly #tickets = new Map<string, Prepared>();
  readonly #runs = new Map<string, Running>();
  readonly #results = new Map<string, Result>();

  constructor(options: Options) {
    this.#origins = new Set(options.origins);
    if (!this.#origins.size || [...this.#origins].some(origin => !originName.safeParse(origin).success)) {
      deny('invalid_v6_origins', 400);
    }
    this.#isBusy = options.isBusy;
    this.#journal = new SqliteJournal(options.database);
  }

  get origins() { return [...this.#origins]; }
  active(profile: string) { return this.#probing.has(profile) || this.#runs.has(profile); }

  status(profile: string) {
    const run = this.#runs.get(profile);
    return {
      connected: Boolean(this.transport.current(profile)), running: Boolean(run),
      executionId: run?.executionId, intentId: run?.intentId,
      pending: this.#journal.pending(profile), result: this.#results.get(profile) ?? null
    };
  }

  #available(profile: string) {
    if (this.active(profile) || this.#isBusy(profile)) deny('profile_busy');
    return this.transport.current(profile) ?? deny('bridge_unavailable');
  }

  async prepare(input: unknown) {
    const parsed = probe.safeParse(input);
    if (!parsed.success) deny('invalid_binding', 400);
    const { profile, origin, frameId, tabId, intentId } = parsed.data;
    const owner = this.#available(profile);
    this.#tickets.delete(profile);
    if (!this.#origins.has(origin)) deny('origin_not_allowed', 403);
    const plan = compileWorkflow(parsed.data.workflow);
    if (!plan.ok) return { ok: false, issues: plan.issues };
    const { workflow } = plan;
    const scope = workflow.steps[0]!.action.target.scope;
    const pending = this.#journal.pending(profile);
    if (pending && pending.intentId !== intentId) deny('pending_intent');
    let publish = false;
    for (const [index, { action }] of workflow.steps.entries()) {
      if (action.target.role !== 'button' || action.target.scope !== scope ||
          !(action.type === 'click' && action.effect === 'reversible_navigation' ||
            action.type === 'publish' && action.effect === 'irreversible' && index === workflow.steps.length - 1)) {
        return { ok: false, issues: [{ path: 'steps.' + index + '.action', code: 'unsupported_mv3_action' }] };
      }
      if (action.type === 'publish') publish = true;
    }
    this.#probing.add(profile);
    try {
      const answer = await this.transport.request(owner, {
        kind: 'probe', scope, origin, frameId, ...(tabId === undefined ? {} : { tabId })
      }, AbortSignal.timeout(4500), 4000);
      const info = preview.safeParse(answer);
      if (!info.success) deny('target_unavailable');
      const { context, stage } = info.data;
      if (context.profile !== profile || context.origin !== origin || context.frameId !== frameId ||
          tabId !== undefined && context.tabId !== tabId) deny('context_changed');
      const ticket = randomUUID();
      const reconcile = pending !== null;
      this.#tickets.set(profile, {
        owner, ticket, binding: { intentId, context }, workflow, publish, reconcile,
        expires: performance.now() + 120_000
      });
      return { ok: true, ticket, context, stage, publish: publish && !reconcile, reconcile };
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
    if (reconcile ? pending?.intentId !== binding.intentId : pending !== null) deny('stale_preview');
    if (!reconcile && publish && !approvePublish) deny('approval_required', 403);
    this.#tickets.delete(profile);
    const run = { executionId: randomUUID(), controller: new AbortController(), intentId: binding.intentId };
    this.#runs.set(profile, run);
    this.#results.delete(profile);
    const engine = new StepEngine({
      adapter: new Mv3Adapter(this.transport, peer), journal: this.#journal,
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
