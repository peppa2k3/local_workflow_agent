function decideNextAttempt(s, body) {
  const step = s.currentStep;
  const allowed = (s.steps[s.index].attempts || 0) <= (step.retry?.attempts || 0);
  if (s.attempt.mode === 'inspect') {
    if (allowed && step.sideEffect === 'menu' && body.observation === 'closed' && sameAttemptPage(s, body)) return 'execute';
    if (allowed && !s.restored && step.action === 'upload' && step.reconcile?.retrySelector && s.attempt.prepared &&
        body.observation === 'safe_to_retry' && body.evidence === step.reconcile.value && sameAttemptPage(s, body)) return 'execute';
    return null;
  }
  if (body.ok) return !body.confirmed && step.reconcile ? 'inspect' : null;
  if (body.errorType === 'upload_rejected' || body.errorType === 'stopped') return null;
  if (body.errorType === 'retry_proof_changed' || (step.sideEffect === 'menu' && body.errorType === 'menu_state_changed')) return 'inspect';
  if (body.dispatched !== false && (step.reconcile || step.sideEffect === 'menu')) return 'inspect';
  if (!allowed || !['element_not_found', 'element_not_actionable', 'target_changed', 'page_busy', 'completion_timeout'].includes(body.errorType)) return null;
  const repeatable = ['waitFor', 'setDate', 'setTime'].includes(step.action) || (step.action === 'type' && step.clear !== false);
  if (body.dispatched === false || repeatable) return 'execute';
  return null;
}

function sameAttemptPage(s, body) {
  if (!s.attempt.url || !Number.isInteger(body.tabId) || body.tabId !== s.attempt.tabId) return false;
  try { return new URL(body.pageUrl).origin === new URL(s.attempt.url).origin; } catch { return false; }
}

function validObservation(s, body) {
  if (body.observation !== 'satisfied' || !sameAttemptPage(s, body)) return false;
  const proof = s.currentStep.reconcile;
  if (s.currentStep.sideEffect === 'menu') return true;
  if (!s.attempt.prepared || !proof) return false;
  return proof.url ? body.pageUrl === proof.url : body.evidence === proof.value;
}

module.exports = { decideNextAttempt, validObservation };
