function isPublish(step) {
  return step.sideEffect === 'publish' || (step.successCondition ?? step.completion)?.stage === 'published';
}

function validatePublication(steps) {
  const publishing = step => isPublish(step) || (step.action === 'click' &&
    /^(đăng|publish|post)$/iu.test(String(step.target?.locator || step.locator || '').trim()));
  const last = steps.findLastIndex(publishing);
  for (let index = 0; index <= last; index++) {
    const step = steps[index], condition = step.successCondition ?? step.completion;
    if (step.onError === 'continue') throw Error('Không cho phép bỏ qua lỗi trong luồng đăng.');
    if (['click', 'upload'].includes(step.action) && !step.reconcile &&
        !String(condition?.selector || condition?.locator || '').trim()) {
      throw Error('Bước ' + (index + 1) + ': cần điều kiện xác nhận trước khi chạy kịch bản đăng.');
    }
    if (publishing(step) && condition?.stage !== 'published' && !step.reconcile) {
      throw Error('Bước Đăng cần completion.stage=published hoặc điều kiện đối soát.');
    }
  }
}

function needsReview(run) {
  return (run.steps || []).some(step => step.stage === 'published' || step.state === 'unverified' ||
    (['click', 'upload'].includes(step.action) && ['interrupted', 'cancelled', 'failed'].includes(step.state) &&
      step.started_at && step.dispatched !== false));
}

// Never use a generic operator retry to bypass the dispatch guard.
function recoveryMode(s, record) {
  const step = s.currentStep || s.workflow.steps[s.index];
  if (['click', 'upload'].includes(step.action) && record.dispatched !== false) {
    return s.attempt?.managed && s.attempt.prepared && (step.reconcile || step.completion?.reelLink) ? 'inspect' : 'stop';
  }
  if (record.dispatched !== false && (['openUrl', 'closeTab', 'scroll'].includes(step.action) ||
      (step.action === 'type' && step.clear === false))) return 'stop';
  return 'retry';
}

function maySkip(step, record) {
  return step?.onError === 'continue' && !isPublish(step) && step.action !== 'upload' &&
    record.dispatched === false && record.error_type === 'element_not_found' && record.verification === 'failed';
}

function decideNextAttempt(s, body) {
  const step = s.currentStep;
  const allowed = (s.steps[s.index].attempts || 0) <= (step.retry?.attempts || 0);
  if (s.attempt.mode === 'inspect') {
    if (s.attempt.readOnly) return null;
    if (allowed && step.sideEffect === 'menu' && body.observation === 'closed' && sameAttemptPage(s, body)) return 'execute';
    if (allowed && !s.restored && step.action === 'upload' && step.reconcile?.retrySelector && s.attempt.prepared &&
        body.observation === 'safe_to_retry' && body.evidence === step.reconcile.value && sameAttemptPage(s, body)) return 'execute';
    return null;
  }
  if (body.ok) return !body.confirmed && step.reconcile ? 'inspect' : null;
  if (body.errorType === 'upload_rejected' || body.errorType === 'stopped') return null;
  if (body.errorType === 'retry_proof_changed' || (step.sideEffect === 'menu' && body.errorType === 'menu_state_changed')) return 'inspect';
  if (body.dispatched !== false && (step.reconcile || step.completion?.reelLink || step.sideEffect === 'menu')) return 'inspect';
  if (!allowed || !['element_not_found', 'element_not_actionable', 'target_changed', 'page_busy', 'completion_timeout', 'navigation_timeout', 'page_unresponsive', 'text_mismatch'].includes(body.errorType)) return null;
  const repeatable = ['waitFor', 'setDate', 'setTime'].includes(step.action) || (step.action === 'type' && step.clear !== false);
  if (!['click', 'upload', 'type', 'waitFor', 'setDate', 'setTime'].includes(step.action)) return null;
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
  if (!s.attempt.prepared) return false;
  if (s.currentStep.completion?.reelLink) return Boolean(body.publicationUrl) && body.evidence === body.publicationUrl;
  if (!proof) return false;
  return proof.url ? body.pageUrl === proof.url : body.evidence === proof.value;
}

module.exports = { validatePublication, needsReview, decideNextAttempt, validObservation, isPublish, recoveryMode, maySkip };
