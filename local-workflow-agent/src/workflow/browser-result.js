const { recordUploadResult } = require('./steps/upload');
const { updateTabs } = require('./steps/tabs');
const { decideNextAttempt, validObservation } = require('./attempt-policy');

function createBrowserResults({ endStep, persist, advance, fail, expire, activity }) {
  // A definite failure stops the run unless the step opted in with onError: 'continue'. An unverified
  // outcome (the action was sent but success could not be confirmed) always stops: the page must be
  // checked by a person, because repeating a post/upload could duplicate it.
  function stepFailed(s, body, allowContinue) {
    const record = s.steps[s.index];
    const unverified = body.status === 'unverified';
    const reason = body.error || 'Action failed';
    const message = unverified
      ? `Step ${s.index + 1}: ${reason}. Kết quả chưa xác định: chưa xác nhận được thao tác trên trang có thành công hay không. Hãy kiểm tra trang trước khi chạy lại để tránh đăng/upload trùng.`
      : `Step ${s.index + 1}: ${reason}`;
    Object.assign(record, { stage: body.stage || record.stage || null, error_type: body.errorType || 'action_failed', verification: unverified ? 'unverified' : 'failed',
      attempts: body.attempts ?? record.attempts ?? 1, dispatched: typeof body.dispatched === 'boolean' ? body.dispatched : null });
    if (!unverified && allowContinue && s.currentStep?.action !== 'upload' && body.errorType === 'element_not_found' && body.dispatched === false && s.currentStep?.onError === 'continue') {
      Object.assign(record, { continued: true });
      endStep(s, 'failed', message); persist(s);
      s.releaseMedia?.(); s.releaseMedia = null;
      s.index++;
      void advance(s, s.runId);
      return;
    }
    s.errorType = unverified ? 'unverified' : record.error_type;
    if (unverified) Object.assign(record, { state: 'unverified', ended_at: new Date().toISOString(), error: message,
      elapsed_ms: record.started_at ? Date.now() - Date.parse(record.started_at) : 0 });
    fail(s, message);
  }
  function result(s, body) {
    if (!s.running || !s.inFlight || body.runId !== s.runId || body.id !== s.index) return;
    if ((s.requireToken || body.token !== undefined) && body.token !== s.stepToken) return; // Response to an earlier dispatch.
    if (s.attempt.managed && body.attemptId !== s.attempt.id) return;
    if (Date.now() > s.deadline || Date.now() > s.runDeadline) { expire(); return; }
    s.inFlight = false;
    const selectedFile = s.currentStep.action === 'upload' && body.token === s.stepToken && body.selectedFile === s.currentStep.filePath;
    if (selectedFile) s.steps[s.index].file_selected = true;
    let reconciled = false;
    if (s.attempt.managed) {
      const record = s.steps[s.index];
      body = { ...body, attempts: record.attempts };
      if (body.ok && s.attempt.mode === 'execute' && ['click', 'upload'].includes(s.currentStep.action) && !s.attempt.prepared) {
        body = { ...body, ok: false, status: 'unverified', errorType: 'missing_prepare', error: 'Thiếu xác nhận chuẩn bị từ runner' };
      }
      if (s.attempt.mode === 'inspect') {
        reconciled = body.ok && validObservation(s, body);
        if (!reconciled) body = { ...body, ok: false, status: 'unverified', errorType: 'outcome_unknown',
          error: 'Chưa đủ bằng chứng xác nhận kết quả của attempt trước.' };
        else {
          record.reconciled = { attemptId: s.attempt.id, evidence: body.evidence || body.pageUrl };
          body.confirmed = true;
        }
      }
      const mode = decideNextAttempt(s, body);
      if (mode) {
        s.attempt.state = mode === 'inspect' ? 'unverified' : 'retryable';
        s.attempt.error = body.error;
        s.pendingMode = mode;
        s.retryAt = Date.now() + (mode === 'execute' ? (s.currentStep.retry?.delayMs ?? 1000) : 0);
        persist(s);
        return;
      }
    }
    if (typeof body.actionUrl === 'string') s.steps[s.index].action_url = body.actionUrl;
    if (Number.isInteger(body.attempts)) s.steps[s.index].attempts = body.attempts;
    if (!body.ok) return stepFailed(s, body, true);
    const { action, completion } = s.currentStep;
    const risky = ['click', 'upload'].includes(action);
    const positiveRequired = action === 'upload' || Boolean(completion?.stage);
    const confirmed = reconciled || body.confirmed === true && (action !== 'upload' || selectedFile) && (!risky ||
      (Boolean(completion?.locator || completion?.selector) &&
        (!positiveRequired || !completion.state || ['visible', 'enabled'].includes(completion.state))));
    Object.assign(s.steps[s.index], { stage: body.stage || null, verification: confirmed ? 'confirmed' : 'not_verified' });
    if (action === 'upload' && confirmed) s.steps[s.index].website_confirmed = true;
    s.lastStepMs = Date.now() - s.stepStartedAt;
    updateTabs(s, body);
    try {
      recordUploadResult(s, body, confirmed, activity);
      if (s.currentUrl) s.steps[s.index].result_url = s.currentUrl;
      if (risky && !confirmed) return stepFailed(s, {
        ...body, status: 'unverified', errorType: 'completion_unverified', dispatched: true,
        error: action === 'upload' ? 'Cần tín hiệu từ trang xác nhận upload sau khi chọn file' : 'Cần điều kiện hoàn tất xác nhận kết quả click'
      }, false);
      endStep(s, 'succeeded'); persist(s);
      s.releaseMedia?.(); s.releaseMedia = null;
    } catch (error) { return fail(s, error); }
    s.index++;
    void advance(s, s.runId);
  }
  return { result, stepFailed };
}

module.exports = { createBrowserResults };
