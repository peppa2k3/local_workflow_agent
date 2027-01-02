const { randomUUID } = require('crypto');
const { setTimeout: delay } = require('timers/promises');
const { overrideVariables } = require('./variables');
const { createConfirmations } = require('./confirmations');
const { createBrowserDispatch } = require('./browser-dispatch');
const { createBrowserResults } = require('./browser-result');
const { linkUpload, beginUpload } = require('./steps/upload');
const { runDownload } = require('./steps/download-video');
const { validatePublication, recoveryMode, maySkip, isPublish } = require('./attempt-policy');
const { runSplit } = require('./steps/split-video');

function createWorkflows({ isV6Active = () => false, scenarios, defaultProfile, profiles, journal, sharesConfirmations = () => false, onChange = () => {}, openProfile, openFolder, downloadVideo, activity, prepareUpload, mediaGuard }) {
  const sessions = new Map();
  const completed = new Map();
  const recovery = new Map((journal?.recover() || []).map(saved => [saved.profile, saved]));
  const { confirm, resolveConfirmation } = createConfirmations({ session, persist, stop, status, sharesConfirmations });
  const { connect, next, prepareAttempt } = createBrowserDispatch({ scenarios, session, fail, pauseStep, persist });
  const { result, stepFailed } = createBrowserResults({ endStep, persist, advance, fail, pauseStep, expire, activity });

  activity?.onPageRemap?.(remap => {
    for (const s of sessions.values()) remap(s);
    for (const run of completed.values()) remap(run);
  });
  function persist(s, request) {
    if (!s.executionId) return;
    journal?.save(s, request);
    activity?.saveRun(runStatus(s));
  }
  function endStep(s, state, error = '') {
    const record = s.steps?.[s.index];
    if (!record || !['running', 'pending'].includes(record.state)) return;
    Object.assign(record, { state, ended_at: new Date().toISOString(), error });
    record.elapsed_ms = record.started_at ? Date.now() - Date.parse(record.started_at) : 0;
  }
  function runStatus(s) {
    return { ...status(s.profile), runId: s.executionId, canReplay: Boolean(activity?.saveReplay), scenario: s.scenarioName, state: s.running ? 'running' : s.outcome,
      waiting: s.running && (s.inFlight || s.localPending), startedAt: s.startedAt, endedAt: s.endedAt || null };
  }
  function finish(s, outcome) {
    if (outcome === 'succeeded') {
      const blocked = s.steps.find((record, index) => {
        const step = s.workflow.steps[index];
        if (record.state !== 'succeeded') return !(record.continued && maySkip(step, record));
        return isPublish(step) && (record.verification !== 'confirmed' || record.stage !== 'published');
      });
      if (blocked) {
        s.index = blocked.index;
        outcome = 'failed';
        s.error = blocked.error || 'Thiếu bằng chứng hoàn thành bước ' + blocked.number;
        s.errorType ||= 'completion_unverified';
      }
    }
    if (outcome !== 'succeeded') endStep(s, outcome === 'failed' ? 'failed' : 'cancelled', s.error);
    s.running = false; s.connectionDeadline = 0; s.inFlight = false; s.localPending = false; s.endedAt = Date.now(); s.outcome = outcome;
    try { persist(s); } catch (error) { s.error = `Cannot persist workflow history: ${error.message}`; s.outcome = 'failed'; }
    if (s.executionId) completed.set(s.executionId, runStatus(s));
    onChange();
    while (completed.size > 200) completed.delete(completed.keys().next().value);
  }
  function getRun(id) {
    for (const saved of recovery.values()) {
      if (saved.executionId === id && profiles().some(item => item.directory === saved.profile)) session(saved.profile);
    }
    for (const s of sessions.values()) if (s.running && s.executionId === id) return runStatus(s);
    return completed.has(id) ? structuredClone(completed.get(id)) : activity?.readRun(id) || null;
  }
  function stopRun(id) {
    getRun(id);
    for (const s of sessions.values()) if (s.running && s.executionId === id) { stop(s.profile); return getRun(id); }
    return getRun(id);
  }
  function session(profile = defaultProfile) {
    if (!profiles().some(item => item.directory === profile)) throw new Error('Unknown Chrome profile');
    if (!sessions.has(profile)) sessions.set(profile, {
      profile, running: false, runId: randomUUID(), index: 0, workflow: null,
      inFlight: false, localPending: false, clientId: null, lastContact: 0,
      error: '', tabId: null, deadline: 0, controller: new AbortController(), picker: { id: 0, active: false, result: null }
    });
    const s = sessions.get(profile);
    if (recovery.has(profile)) {
      Object.assign(s, recovery.get(profile), { running: true, restored: true, inFlight: false, localPending: false, pendingMode: 'inspect',
        awaitingFirstBrowserStep: false, outcome: 'running', requireToken: true });
      recovery.delete(profile);
    }
    return s;
  }
  function status(profile) {
    const s = session(profile);
    return {
      profile: s.profile, remote: s.remote === true, running: s.running, runId: s.runId, index: s.index,
      executionId: s.executionId || null, state: s.running ? 'running' : s.outcome || 'idle', scenario: s.scenarioName || null,
      total: s.workflow?.steps.length || 0, action: s.workflow?.steps[s.index]?.action || null,
      stepLabel: s.currentStep?.label?.trim() || s.workflow?.steps[s.index]?.label?.trim() || `Bước ${s.index + 1}`,
      errorType: s.errorType || null, extensionConnected: Date.now() - s.lastContact < 10000, bridgeVersion: s.bridgeVersion ?? null, waitingForProfile: s.running && Boolean(s.connectionDeadline), error: s.error,
      paused: Boolean(s.confirmation), confirmation: s.confirmation ? structuredClone(s.confirmation) : null,
      tabId: s.tabId, waiting: s.inFlight || s.localPending,
      elapsedMs: s.startedAt ? (s.endedAt || Date.now()) - s.startedAt : 0,
      stepElapsedMs: s.running && s.stepStartedAt ? Date.now() - s.stepStartedAt : 0,
      lastStepMs: s.lastStepMs ?? null, download: s.download || null,
      steps: structuredClone(s.steps || []), stoppedAtStep: !s.running && s.outcome !== 'succeeded' && s.workflow ? s.index + 1 : null
    };
  }
  function stop(profile) {
    const s = session(profile);
    s.controller.abort(); s.controller = new AbortController();
    s.releaseMedia?.(); s.releaseMedia = null; s.confirmation = null; s.decide = null;
    if (s.running) finish(s, s.error ? 'failed' : 'cancelled');
    s.running = false; s.inFlight = false; s.localPending = false;
    s.picker.active = false; s.runId = randomUUID();
  }
  function fail(s, error) {
    s.error = String(error.message || error); stop(s.profile);
  }
  async function pauseStep(s, error) {
    const runId = s.runId, record = s.steps[s.index];
    s.inFlight = false;
    s.pendingMode = null;
    s.error = String(error.message || error);
    endStep(s, 'failed', s.error);
    try {
      const mode = recoveryMode(s, record);
      const choice = await confirm(s, { kind: 'stepError', message: s.error, action: record.action, recoveryMode: mode });
      if (!s.running || s.runId !== runId) return;
      if (choice !== 'retry' || mode === 'stop') return fail(s, s.error);
      s.error = ''; s.errorType = '';
      if (mode === 'inspect') {
        // Keep the prepared attempt, tab and media lock. A probe can never reissue the input.
        s.pendingMode = 'inspect'; s.localPending = false; s.retryAt = 0;
        s.attempt.readOnly = true;
        Object.assign(record, { state: 'running', error: '', ended_at: null });
        persist(s);
        return;
      }
      s.releaseMedia?.(); s.releaseMedia = null;
      s.runId = randomUUID();
      s.steps[s.index] = { number: record.number, index: record.index, label: record.label,
        action: record.action, state: 'pending', decisions: record.decisions,
        previousAttempts: (record.previousAttempts || 0) + (record.attempts || 1) };
      void advance(s, s.runId);
    } catch (issue) {
      if (s.running && s.runId === runId) fail(s, issue);
    }
  }
  async function advance(s, runId) {
    s.localPending = true;
    try {
      while (s.running && s.runId === runId && s.index < s.workflow.steps.length) {
        s.currentStep = null;
        const record = s.steps[s.index];
        s.attempt = { id: randomUUID(), state: 'started' };
        s.pendingMode = null;
        s.retryAt = 0;
        Object.assign(record, { state: 'running', attemptId: s.attempt.id, started_at: new Date().toISOString() });
        s.stepStartedAt = Date.now(); persist(s);
        const step = scenarios.prepareStep(s.workflow.steps[s.index], s.uploadPath, s.runtime);
        s.currentStep = step;
        const warnings = [...new Set([...(s.workflow.steps[s.index].warnings || []), ...(step.warnings || [])])];
        if (warnings.length) record.warnings = warnings;
        linkUpload(s, step, record);
        if (step.url) record.url = step.url;
        if (step.action === 'upload') {
          const pending = beginUpload(s, step, record, runId, { prepareUpload, activity, mediaGuard, confirm });
          if (pending) await pending;
          if (!s.running || s.runId !== runId) return;
        }
        persist(s);
        if (step.action === 'wait') await delay(step.ms, undefined, { signal: s.controller.signal });
        else if (step.action === 'downloadVideo') await runDownload(s, step, record, runId, downloadVideo, confirm);
        else if (step.action === 'splitVideo') await runSplit(s, step, record, runId, downloadVideo, confirm);
        else if (step.action === 'openFolder') await openFolder(step.path);
        else {
          s.readySince = Date.now();
          ensureProfile(s);
          break;
        }
        if (!s.running || s.runId !== runId) return;
        s.lastStepMs = Date.now() - s.stepStartedAt;
        endStep(s, 'succeeded'); persist(s);
        s.index++;
      }
      if (s.runId === runId && s.index === s.workflow.steps.length) finish(s, 'succeeded');
    } catch (error) {
      if (s.runId === runId) {
        if (error.type === 'upload_source') s.errorType = s.steps[s.index].error_type = error.type;
        void pauseStep(s, error);
      }
    } finally {
      if (s.runId === runId) s.localPending = false;
    }
  }
  function ensureProfile(s) {
    if (s.connectionDeadline || Date.now() - s.lastContact < 10000) return;
    const runId = s.runId;
    s.connectionDeadline = Date.now() + 60000;
    if (!openProfile) return;
    openProfile(s.profile).catch(error => {
      if (s.running && s.runId === runId && s.connectionDeadline) fail(s, error);
    });
  }
  function start(profile, scenario, uploadPath = '', scenarioName = null, variables = {}, timeoutMs, executionId = null, remote = false, request = null) {
    if (executionId) {
      if (!/^[0-9a-f-]{36}$/.test(executionId)) throw new Error('Invalid execution ID');
      if (getRun(executionId)) throw new Error('Execution ID already exists');
    }
    const s = session(profile);
    if (isV6Active(s.profile) || journal?.pendingV6?.(s.profile)) {
      throw new Error('Profile đang chạy hoặc chờ đối soát Engine v6. Kiểm tra dashboard v6 trước khi chạy lại.');
    }
    if (s.running) throw new Error('Stop this profile before starting another scenario');
    const workflow = scenarios.prepare(overrideVariables(scenario, variables), uploadPath);
    validatePublication(workflow.steps);
    stop(profile);
    Object.assign(s, { workflow, remote, restored: false, attempt: null, pendingMode: null, retryAt: 0, scenarioName: scenarioName || scenario.name || null, uploadPath, currentStep: null, currentUrl: '', uploadFile: null,
      steps: workflow.steps.map((step, index) => ({ index, number: index + 1, action: step.action, label: step.label?.trim() || `Bước ${index + 1}`,
        state: 'pending', started_at: null, ended_at: null, error: '' })),
      awaitingFirstBrowserStep: true, connectionDeadline: 0, runtime: {}, index: 0, download: null, error: '', errorType: '', tabId: null, openedTabIds: [], running: true, startedAt: Date.now(), endedAt: null, lastStepMs: null });
    s.executionId = executionId || s.runId; s.outcome = 'running';
    const defaultTimeout = workflow.steps.some(step => step.action === 'splitVideo') ? 24 * 3600000 : 3600000;
    s.runDeadline = Date.now() + (timeoutMs ?? defaultTimeout);
    try {
      activity?.saveReplay?.(s.executionId, { scenario, variables, uploadPath, timeoutMs });
      persist(s, request);
    } catch (error) { s.running = false; s.outcome = 'failed'; throw error; }
    onChange();
    void advance(s, s.runId);
    return getRun(s.executionId);
  }
  function expire() {
    for (const s of sessions.values()) {
      const runExpired = Date.now() > s.runDeadline;
      if (s.running && !s.inFlight && runExpired) {
        if (s.pendingMode === 'inspect') stepFailed(s, { status: 'unverified', errorType: 'run_timeout', error: 'Hết hạn trước khi đối soát xong' }, false);
        else fail(s, 'Workflow execution timed out');
        continue;
      }
      if (s.confirmation) continue;
      if (s.running && !s.inFlight && !s.localPending && Date.now() >= (s.retryAt || 0)) {
        // /state is not proof that a worker is accepting work. Bound the dispatch gap as well.
        s.readySince ??= Date.now();
        if (Date.now() - s.readySince > 70000 && !s.connectionDeadline) {
          fail(s, 'Extension không nhận bước mới trong 70 giây. Kiểm tra profile và tải lại extension.');
          continue;
        }
        if (s.connectionDeadline && Date.now() >= s.connectionDeadline) {
          fail(s, `Extension chưa kết nối với ${s.profile} sau 60 giây. Kiểm tra extension và profile trong Extension options.`);
          continue;
        }
        ensureProfile(s);
      }
      if (s.running && s.inFlight && (runExpired || Date.now() > s.deadline)) {
        if (!runExpired && s.attempt?.managed && s.attempt.mode === 'execute' && (s.currentStep.reconcile || s.currentStep.completion?.reelLink || s.currentStep.sideEffect === 'menu')) {
          s.attempt.state = 'unverified';
          s.pendingMode = 'inspect';
          s.inFlight = false;
          persist(s);
          continue;
        }
        // The extension is silent: the action may or may not have run, so a click/upload is "unverified".
        const risky = ['click', 'upload'].includes(s.currentStep?.action);
        stepFailed(s, { ok: false, status: risky ? 'unverified' : 'failed', errorType: runExpired ? 'run_timeout' : 'agent_timeout', dispatched: null,
          error: runExpired ? 'Workflow execution timed out' : `Step timed out: extension không phản hồi trong ${Math.round((s.steps[s.index].timeouts?.budgetMs || 0) / 1000)} giây` }, false);
      }
    }
  }
  function usesScenario(name) {
    return [...sessions.values()].some(s => s.running && s.scenarioName === name);
  }
  return { findRequest: journal?.findRequest, resolveConfirmation, usesScenario, session, status, start, stop, connect, next, prepareAttempt, result, expire, getRun, stopRun,
    listRuns: profile => activity ? activity.listRuns(profile) : [...completed.values()].filter(run => !profile || run.profile === profile).reverse() };
}

module.exports = { createWorkflows };
