import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BrowserAdapter, Inspection, Request, Snapshot } from '@local-workflow/engine-core';

const peer = z.object({
  profile: z.string().min(1).max(256),
  clientId: z.uuid(),
  workerId: z.uuid(),
  visualV6: z.literal(1).optional(),
  recorderV6: z.literal(1).optional()
});
const reply = peer.extend({ commandId: z.uuid() });
export type Peer = z.output<typeof peer>;

type Command = {
  kind: 'probe' | 'inspect' | 'dispatch' | 'observe' | 'record-start' | 'record-stop' | 'capture';
  roi?: string;
  confirmVisual?: boolean;
  useVisual?: boolean;
  phase?: 'before' | 'after';
  recordingId?: string;
  recordUntil?: number;
  discard?: boolean;
  origin: string;
  frameId: number;
  scope: string;
  tabId?: number;
  documentId?: string;
  entityKey?: string;
  attemptId?: string;
  action?: Request['step']['action'];
  stage?: string;
  token?: string;
};
type Pending = {
  owner: Peer;
  command: Command;
  commandId: string;
  deadline: number;
  state: 'queued' | 'delivered' | 'claimed';
  resolve(value: unknown): void;
  reject(error: Error): void;
};
function same(a: Peer, b: Peer) {
  return a.profile === b.profile && a.clientId === b.clientId && a.workerId === b.workerId;
}

/** One outstanding call per profile. A delivered command never goes back in the queue. */
export class Transport {
  readonly #peers = new Map<string, { owner: Peer; seen: number }>();
  readonly #calls = new Map<string, Pending>();

  current(profile: string) {
    const item = this.#peers.get(profile);
    return item && performance.now() - item.seen < 10_000 ? item.owner : undefined;
  }

  poll(input: unknown) {
    const parsed = peer.safeParse(input);
    if (!parsed.success) return;
    const owner = parsed.data;
    this.#peers.set(owner.profile, { owner, seen: performance.now() });
    const pending = this.#calls.get(owner.profile);
    if (!pending) return;
    if (!same(owner, pending.owner)) {
      pending.reject(new Error('worker_changed'));
      return;
    }
    if (pending.state !== 'queued' || performance.now() >= pending.deadline) return;
    pending.state = 'delivered';
    return {
      ...pending.command, commandId: pending.commandId,
      expiresAt: Date.now() + Math.floor(pending.deadline - performance.now())
    };
  }

  receive(kind: 'claim' | 'result', input: unknown): boolean {
    const parsed = reply.extend({ ok: z.boolean().optional(), value: z.unknown().optional() }).safeParse(input);
    if (!parsed.success) return false;
    const data = parsed.data;
    const pending = this.#calls.get(data.profile);
    if (!pending || pending.commandId !== data.commandId || !same(pending.owner, data) ||
        pending.state === 'queued' || performance.now() >= pending.deadline) return false;
    if (kind === 'claim') {
      if (pending.command.kind !== 'dispatch' || pending.state !== 'delivered') return false;
      pending.state = 'claimed';
      return true;
    }
    if (pending.command.kind === 'dispatch' && pending.state !== 'claimed') return false;
    if (data.ok !== true) pending.reject(new Error('bridge_error'));
    else pending.resolve(data.value);
    return true;
  }

  async request(owner: Peer, command: Command, signal: AbortSignal, remainingMs: number) {
    signal.throwIfAborted();
    const current = this.current(owner.profile);
    if (!current || !same(current, owner)) throw new Error('bridge_unavailable');
    if (this.#calls.has(owner.profile)) throw new Error('bridge_busy');
    const timeout = Math.min(4000, remainingMs);
    return new Promise<unknown>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.#calls.delete(owner.profile);
      };
      const abort = () => { finish(); reject(new Error('call_interrupted')); };
      const timer = setTimeout(abort, timeout);
      signal.addEventListener('abort', abort, { once: true });
      this.#calls.set(owner.profile, {
        owner, command, commandId: randomUUID(), deadline: performance.now() + timeout, state: 'queued',
        resolve(value) { finish(); resolve(value); },
        reject(error) { finish(); reject(error); }
      });
    });
  }
}

export class Mv3Adapter implements BrowserAdapter {
  readonly #transport: Transport;
  readonly #owner: Peer;
  readonly #visual: boolean;
  constructor(transport: Transport, owner: Peer, visual = false) {
    this.#visual = visual && owner.visualV6 === 1;
    this.#transport = transport;
    this.#owner = owner;
  }

  #call(req: Request, kind: 'inspect' | 'observe' | 'dispatch', token?: string) {
    const { profile, ...context } = req.context;
    if (profile !== this.#owner.profile) throw new Error('profile_changed');
    return this.#transport.request(this.#owner, {
      kind, ...context, scope: req.step.action.target.scope, attemptId: req.attemptId,
      ...(kind === 'observe' ? {} : { action: req.step.action, stage: req.step.precondition.stage }),
      ...(this.#visual && req.step.visualEvidence && context.frameId === 0 ? { useVisual: true } : {}),
      ...(req.confirmVisual ? { confirmVisual: true } : {}),
      ...(token ? { token } : {})
    }, req.signal, req.remainingMs);
  }

  async inspect(req: Request) {
    // The core validates observations with its strict runtime schemas before use.
    return await this.#call(req, 'inspect') as Inspection | null;
  }

  async dispatch(req: Request, token: string) {
    const result = await this.#call(req, 'dispatch', token);
    if (result === 'not_sent') return 'not_sent' as const;
    if (result !== 'sent') throw new Error('unknown_dispatch');
  }

  async capture(req: Request, phase: 'before' | 'after') {
    const { profile, ...context } = req.context;
    const rule = req.step.visualEvidence;
    if (!this.#visual || !rule || context.frameId !== 0 || profile !== this.#owner.profile) return null;
    const data = await this.#transport.request(this.#owner, {
      kind: 'capture', ...context, scope: req.step.action.target.scope, attemptId: req.attemptId,
      roi: rule.roi, phase, stage: (phase === 'before' ? req.step.precondition : req.step.postcondition).stage
    }, req.signal, req.remainingMs);
    if (typeof data !== 'string' || data.length > 65536) return null;
    return Buffer.from(data, 'base64');
  }

  async observe(req: Request) {
    return await this.#call(req, 'observe') as Snapshot | null;
  }
}
