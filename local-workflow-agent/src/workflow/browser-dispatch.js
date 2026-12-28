const { randomUUID } = require('crypto');
const { checkUploadSource } = require('./steps/upload');

function createBrowserDispatch({ scenarios, session, fail, pauseStep, persist }) {
  function connect(body) {
    if (!body.profile || typeof body.clientId !== 'string' || !body.clientId) {
      throw new Error('Reload the extension and configure its Chrome profile in Extension options');
    }
    const s = session(body.profile);
    if (s.clientId && s.clientId !== body.clientId && (s.running || Date.now() - s.lastContact < 10000)) {
      throw new Error('Another extension is connected as this profile. Check Extension options in both profiles.');
    }
    if (s.clientId !== body.clientId) s.bridgeVersion = null;
    s.clientId = body.clientId; s.lastContact = Date.now();
    return s;
  }
  function prepareAttempt(s, body) {
    if (!s.running || !s.inFlight || !s.attempt?.managed || s.attempt.mode !== 'execute' ||
        Date.now() > s.deadline || Date.now() > s.runDeadline ||
        s.attempt.state !== 'issued' || body.runId !== s.runId || body.id !== s.index ||
        body.attemptId !== s.stepToken || !Number.isInteger(body.tabId) || !/^https?:\/\//.test(body.url)) throw Error('Attempt hết hiệu lực');
    const origin = new URL(body.url).origin;
    if (s.currentStep.bindMedia && (body.tabId !== s.tabId || !s.currentUrl || origin !== new URL(s.currentUrl).origin)) {
      throw Error('Tab hoặc origin của bản nháp đã thay đổi');
    }
    if (s.steps[s.index].attempts > 1 && s.attempt.url &&
        (body.tabId !== s.attempt.tabId || origin !== new URL(s.attempt.url).origin)) {
      throw Error('Tab hoặc origin đã thay đổi trước khi thử lại');
    }
    Object.assign(s.attempt, { state: 'prepared', prepared: true, tabId: body.tabId, url: body.url });
    persist(s);
  }
  function next(s, protocol, workerId, bridgeVersion) {
    s.bridgeVersion = Number.isInteger(bridgeVersion) && bridgeVersion > 0 && bridgeVersion <= 1000 ? bridgeVersion : null;
    const answer = { running: s.running, paused: Boolean(s.confirmation), runId: s.runId, step: null, tabId: s.tabId };
    if (s.confirmation?.kind === 'stepError') answer.errorPromptId = s.confirmation.id;
    const managed = protocol === 2 && typeof workerId === 'string' && workerId.length > 0;
    if (s.running && Date.now() > s.runDeadline) return answer;
    if (s.running && s.inFlight && managed && s.attempt?.managed && workerId !== s.attempt.workerId) {
      s.readySince = Date.now();
      s.pendingMode = 'inspect';
      s.inFlight = false;
      s.attempt.state = 'worker_interrupted';
      persist(s);
    }
    if (s.running && !s.confirmation && !s.localPending && !s.inFlight) {
      if (s.pendingMode && (!managed || Date.now() < s.retryAt)) return answer;
      if (!managed && (s.currentStep.sideEffect || s.currentStep.reconcile || s.currentStep.retry?.attempts > 0)) {
        fail(s, 'Reload extension hỗ trợ runner quản lý attempt');
        return { ...answer, running: false };
      }
      if ((s.currentStep.bindMedia || s.currentStep.verifyText || s.currentStep.completion?.reelLink ||
          s.currentStep.completion?.mediaScope || s.currentStep.completion?.replacement) && (!managed || bridgeVersion !== 5)) {
        fail(s, 'Bước này cần extension 5.0. Tải lại extension và trang đích.');
        return { ...answer, running: false };
      }
      s.requireToken = managed || protocol === 1;
      if (!s.requireToken) {
        const warning = 'Reload extension 4.3.0+ để dùng giao thức xác nhận step.';
        const step = s.currentStep;
        if (step.retry || step.onError || step.completion?.stage || step.completion?.timeoutMs || step.completion?.state === 'appearedThenHidden') {
          fail(s, warning);
          return { ...answer, running: false };
        }
        (s.steps[s.index].warnings ||= []).push(warning);
      }
      const mode = s.pendingMode || 'execute';
      if (s.currentStep.action === 'upload' && mode === 'execute') {
        try {
          s.currentStep.fileSize = checkUploadSource(s.currentStep.filePath);
          s.steps[s.index].source_ready = true;
          s.steps[s.index].stage = 'source_ready';
        } catch (error) {
          s.errorType = s.steps[s.index].error_type = error.type;
          void pauseStep(s, error);
          return { ...answer, paused: true };
        }
      }
      s.readySince = null;
      s.awaitingFirstBrowserStep = false;
      s.connectionDeadline = 0;
      s.inFlight = true;
      s.stepStartedAt = Date.now();
      s.steps[s.index].started_at ||= new Date(s.stepStartedAt).toISOString();
      const step = s.currentStep;
      const budget = scenarios.stepBudget ? scenarios.stepBudget(managed ? { ...step, retry: undefined } : step) : (step.timeoutMs || 10000) + (step.navigationTimeoutMs || 30000) +
        (step.waitAfterMs || 0) + (step.times || 1) * (step.intervalMs || 2500) + 30000;
      s.deadline = Date.now() + budget;
      const previous = s.attempt;
      s.stepToken = previous.state === 'started' ? previous.id : randomUUID();
      const legacyHandoff = !managed && ['click', 'upload'].includes(step.action);
      s.attempt = { id: s.stepToken, managed, mode, workerId, state: legacyHandoff ? 'prepared' : 'issued',
        proofToken: mode === 'inspect' ? previous.proofToken || previous.id : undefined,
        readOnly: previous.readOnly === true, tabId: previous.tabId ?? s.tabId, url: previous.url || s.currentUrl,
        requireRetryProof: step.action === 'upload' && mode === 'execute' && (previous.mode === 'inspect' || previous.requireRetryProof === true),
        prepared: legacyHandoff || (mode === 'inspect' && previous.prepared === true) };
      s.pendingMode = null;
      // The extension stops itself before this budget runs out; the token ties its result to this dispatch.
      const record = s.steps[s.index];
      if (scenarios.stepTimeouts) { record.timeouts = { ...scenarios.stepTimeouts(step), budgetMs: budget }; record.max_attempts = scenarios.stepRetry(step).attempts + 1; }
      answer.step = { ...step, id: s.index, token: s.stepToken, budgetMs: budget };
      record.attemptId = s.stepToken;
      if (managed) {
        if (mode === 'execute') record.attempts = (record.attempts || 0) + 1;
        Object.assign(answer.step, { attemptId: s.stepToken, mode, flowId: s.executionId, proofToken: s.attempt.proofToken, retry: { attempts: 0 }, originUrl: s.attempt.url,
          requireRetryProof: s.attempt.requireRetryProof,
          sideEffect: step.sideEffect || (step.completion?.stage === 'published' && step.action === 'click' ? 'publish' : step.action) });
        answer.tabId = s.attempt.tabId;
      }
      if (step.action === 'closeTab') answer.step.closeTabId = s.openedTabIds.at(-1) ?? null;
      try { persist(s); } catch (error) { fail(s, error); throw error; }
    }
    return answer;
  }
  return { connect, next, prepareAttempt };
}

module.exports = { createBrowserDispatch };
