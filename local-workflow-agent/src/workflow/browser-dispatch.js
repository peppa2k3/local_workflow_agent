const { randomUUID } = require('crypto');
const { checkUploadSource } = require('./steps/upload');

function createBrowserDispatch({ scenarios, session, fail, persist }) {
  function connect(body) {
    if (!body.profile || typeof body.clientId !== 'string' || !body.clientId) {
      throw new Error('Reload the extension and configure its Chrome profile in Extension options');
    }
    const s = session(body.profile);
    if (s.clientId && s.clientId !== body.clientId && (s.running || Date.now() - s.lastContact < 10000)) {
      throw new Error('Another extension is connected as this profile. Check Extension options in both profiles.');
    }
    s.clientId = body.clientId; s.lastContact = Date.now();
    return s;
  }
  function next(s, protocol) {
    const answer = { running: s.running, paused: Boolean(s.confirmation), runId: s.runId, step: null, tabId: s.tabId };
    if (s.running && !s.confirmation && !s.localPending && !s.inFlight) {
      s.requireToken = protocol === 1;
      if (!s.requireToken) {
        const warning = 'Reload extension 4.3.0+ để dùng giao thức xác nhận step.';
        const step = s.currentStep;
        if (step.retry || step.onError || step.completion?.stage || step.completion?.timeoutMs || step.completion?.state === 'appearedThenHidden') {
          fail(s, warning);
          return { ...answer, running: false };
        }
        (s.steps[s.index].warnings ||= []).push(warning);
      }
      if (s.currentStep.action === 'upload') {
        try {
          s.currentStep.fileSize = checkUploadSource(s.currentStep.filePath);
          s.steps[s.index].source_ready = true;
          s.steps[s.index].stage = 'source_ready';
        } catch (error) {
          s.errorType = s.steps[s.index].error_type = error.type;
          fail(s, error);
          return { ...answer, running: false };
        }
      }
      s.awaitingFirstBrowserStep = false;
      s.connectionDeadline = 0;
      s.inFlight = true;
      s.stepStartedAt = Date.now();
      s.steps[s.index].started_at = new Date(s.stepStartedAt).toISOString(); persist(s);
      const step = s.currentStep;
      const budget = scenarios.stepBudget ? scenarios.stepBudget(step) : (step.timeoutMs || 10000) + (step.navigationTimeoutMs || 30000) +
        (step.waitAfterMs || 0) + (step.times || 1) * (step.intervalMs || 2500) + 30000;
      s.deadline = Date.now() + budget;
      s.stepToken = randomUUID();
      // The extension stops itself before this budget runs out; the token ties its result to this dispatch.
      const record = s.steps[s.index];
      if (scenarios.stepTimeouts) { record.timeouts = { ...scenarios.stepTimeouts(step), budgetMs: budget }; record.max_attempts = scenarios.stepRetry(step).attempts + 1; }
      answer.step = { ...step, id: s.index, token: s.stepToken, budgetMs: budget };
      if (step.action === 'closeTab') answer.step.closeTabId = s.openedTabIds.at(-1) ?? null;
    }
    return answer;
  }
  return { connect, next };
}

module.exports = { createBrowserDispatch };
