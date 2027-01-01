import type { Inspection, Issue, Run, Snapshot, Step } from './contracts.js';

export type Request = Readonly<Run & {
  step: Step;
  attemptId: string;
  signal: AbortSignal;
  remainingMs: number;
}>;

export interface BrowserAdapter {
  /** One scoped, read-only measurement. null means temporarily unavailable. */
  inspect(request: Request): Promise<Inspection | null>;
  /** Revalidate the bound token, arm observation and perform at most once. Return not_sent only before invoking any input API. */
  dispatch(request: Request, targetToken: string): Promise<void | 'not_sent'>;
  /** Read only, including after reconnect. Never trigger the action here. */
  observe(request: Request, phase: 'after' | 'reconcile'): Promise<Snapshot | null>;
}

export type Approval = (request: Request) => Promise<boolean>;

export type Status = 'SUCCEEDED' | 'FAILED_BEFORE_DISPATCH' | 'FAILED_VERIFIED'
  | 'BLOCKED' | 'NEEDS_REVIEW' | 'UNKNOWN_OUTCOME' | 'CANCELLED_CONFIRMED';

export type Reason = 'invalid_contract' | 'invalid_run' | 'intent_conflict' | 'profile_busy'
  | 'context_changed' | 'wrong_stage' | 'ambiguous_target' | 'target_unavailable'
  | 'effect_mismatch' | 'approval_required' | 'resume_required' | 'receipt_already_present'
  | 'invalid_observation' | 'deadline' | 'cancelled' | 'adapter_error' | 'journal_error'
  | 'target_changed' | 'missing_proof' | 'rejected' | 'no_effect' | 'verified' | 'replayed_receipt';

export type Phase = 'OBSERVE_BEFORE' | 'RETRY' | 'PREPARED' | 'DISPATCHING' | 'DISPATCHED' | 'NOT_SENT'
  | 'OBSERVE_AFTER' | 'RECONCILE_READ_ONLY' | 'COMMITTED' | 'REPLAYED';

export type TraceEvent = {
  stepId: string;
  attemptId: string;
  phase: Phase;
  elapsedMs: number;
};

export type Result = {
  runId: string;
  status: Status;
  reason: Reason;
  stepId?: string;
  issues?: Issue[];
  trace: TraceEvent[];
};

export type Attempt = {
  intentId: string;
  stepId: string;
  attemptId: string;
  attempt: number;
  baselineReceipt: string | null;
};

export type FinalState = 'succeeded' | 'no_effect' | 'rejected';
export type RecordState = Attempt & { state: 'prepared' | FinalState };

/** All methods are synchronous durability barriers. Fail closed on I/O error. */
export interface Journal {
  bind(intentId: string, fingerprint: string): boolean;
  latest(intentId: string, stepId: string): RecordState | undefined;
  prepare(record: Attempt, profile: string): boolean;
  finish(attemptId: string, state: FinalState, proofDigest: string): boolean;
}
