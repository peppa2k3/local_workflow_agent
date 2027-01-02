import { createHash } from 'node:crypto';
import type { Context, Inspection, Run, Snapshot, Step, Workflow } from './contracts.js';
import type { Attempt } from './ports.js';

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function intentFingerprint(context: Context, workflow: Workflow) {
  return digest([context, workflow]);
}

function sameContext(expected: Context, actual: Context): boolean {
  return expected.profile === actual.profile && expected.origin === actual.origin &&
    expected.tabId === actual.tabId && expected.frameId === actual.frameId &&
    expected.documentId === actual.documentId && expected.entityKey === actual.entityKey;
}

export function checkTarget(run: Run, step: Step, target: Inspection, previousMarker?: string) {
  const { snapshot, matches, actionable, effect, targetToken } = target;
  if (!sameContext(run.context, snapshot.context)) return 'context_changed';
  if (snapshot.obstruction) return snapshot.obstruction;
  if (snapshot.stage !== step.precondition.stage) return 'wrong_stage';
  if (previousMarker && snapshot.markers.filter(key => key === previousMarker).length !== 1) return 'previous_marker_lost';
  if (snapshot.markers.includes(step.postcondition.semanticMarker)) return 'marker_already_present';
  if (target.locatedBy === 'testId' && (!step.action.target.testId || step.action.type !== 'click' ||
      step.action.effect !== 'reversible_navigation')) return 'effect_mismatch';
  if (matches > 1) return 'ambiguous_target';
  if (matches === 0 || !actionable || !targetToken) return 'target_unavailable';
  if (effect !== step.action.effect) return 'effect_mismatch';
  const receipt = snapshot.receipt;
  if (receipt?.intentId === run.intentId && receipt.stepId === step.stepId) return 'receipt_already_present';
  return 'ready';
}

export function verifyEvidence(run: Run, step: Step, record: Attempt, after: Snapshot) {
  if (!sameContext(run.context, after.context)) return 'context_changed';
  if (after.obstruction) return after.obstruction;
  const { receipt, verdict, stage, markers } = after;
  if (verdict) {
    // Only authoritative, attempt-bound negative evidence permits a safe retry.
    if (verdict.attemptId !== record.attemptId || stage !== step.precondition.stage ||
        (receipt ? digest(receipt.id) : null) !== record.baselineReceipt) return 'missing_proof';
    return verdict.kind;
  }
  if (stage !== step.postcondition.stage || markers.filter(key => key === step.postcondition.semanticMarker).length !== 1) {
    return 'missing_proof';
  }
  if (step.action.effect === 'irreversible' &&
      (!receipt || receipt.intentId !== run.intentId || receipt.stepId !== step.stepId ||
       receipt.entityKey !== run.context.entityKey || digest(receipt.id) === record.baselineReceipt)) {
    return 'missing_proof';
  }
  return 'succeeded';
}

export function mayRetry(step: Step, attempt: number, reason: 'target_unavailable' | 'no_effect') {
  return attempt < step.policy.maxAttempts &&
    (reason === 'target_unavailable' || step.action.effect === 'reversible_navigation');
}
