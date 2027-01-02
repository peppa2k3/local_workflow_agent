importScripts('step-policy.js');
importScripts('v6-region.js');
importScripts('v6-bridge.js');
const { stepError, retryConfig, completionTimeout, classify, stageFor, hasResultCondition } = StepPolicy;
const base = 'http://127.0.0.1:34719';
const fileChoosers = new Map();
const debuggerTabs = new Set();
const workerId = crypto.randomUUID();
chrome.debugger.onDetach?.addListener(source => {
  debuggerTabs.delete(source.tabId);
  fileChoosers.delete(source.tabId);
  if (visualSession && visualSession.tabId === source.tabId) {
    clearTimeout(visualSession.timer);
    visualSession = undefined;
  }
});
let polling = false;
let activeJob = null;
let lastPick = null;
let shownErrorPrompt;
const newTabs = new Map();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

chrome.tabs.onCreated.addListener(tab => {
  for (const [id, opened] of newTabs) if (Date.now() - opened.at > 30000) newTabs.delete(id);
  if (tab.openerTabId !== undefined) newTabs.set(tab.openerTabId, { id: tab.id, at: Date.now() });
});

async function identity() {
  const config = await chrome.storage.local.get(['profile', 'clientId']);
  if (!config.profile) throw new Error('Chọn Chrome profile trong Extension options trước khi chạy.');
  if (!config.clientId) {
    config.clientId = crypto.randomUUID();
    await chrome.storage.local.set({ clientId: config.clientId });
  }
  return config;
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method === 'Page.fileChooserOpened' && source.tabId && fileChoosers.has(source.tabId)) {
    fileChoosers.set(source.tabId, params);
  }
});

async function call(path, payload = {}, client, timeoutMs = 5000) {
  client ||= activeJob?.client || await identity();
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, ...client }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Agent HTTP ${response.status}`);
  return data;
}

// Cancellation: one AbortController per job. Everything that waits (sleeps, polling loops, retries)
// observes it, so Stop/timeout ends the step at every layer instead of waiting for the next poll.
const abortError = job => job.abortReason || stepError('Stopped', 'stopped');
function abortJob(job, reason) {
  if (job.abort.signal.aborted || job.finished) return;
  job.abortReason = reason;
  job.abort.abort();
  if (Number.isInteger(job.tabId)) chrome.tabs.sendMessage(job.tabId, { type: 'cancel', runId: job.runId, token: job.token }, { frameId: 0 }).catch(() => {});
}
const sleepJob = (job, ms) => new Promise((resolve, reject) => {
  if (job.abort.signal.aborted) return reject(abortError(job));
  const onAbort = () => { clearTimeout(timer); reject(abortError(job)); };
  const timer = setTimeout(() => { job.abort.signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  job.abort.signal.addEventListener('abort', onAbort, { once: true });
});

// Local checks are free; the agent is asked at most every 500 ms (or when forced). A brief agent hiccup
// (slow machine, busy event loop) must not fail a step: only an explicit stop or 5 consecutive misses do.
async function checkRunning(job, force = false) {
  if (job.abort.signal.aborted) throw abortError(job);
  if (job.deadline && Date.now() > job.deadline) {
    const error = stepError(`Step vượt quá ngân sách thời gian (${job.budgetMs} ms) do agent cấp`, 'step_timeout');
    abortJob(job, error); throw error;
  }
  if (!force && Date.now() - (job.lastCheck || 0) < 500) return;
  job.lastCheck = Date.now();
  let state;
  try { state = await call('/state', {}, job.client); job.stateFailures = 0; }
  catch (error) {
    const transient = error.name === 'TimeoutError' || error instanceof TypeError;
    if (!transient) throw error;
    if (++job.stateFailures >= 5) { const failure = stepError('Mất kết nối tới local agent', 'agent_unreachable'); abortJob(job, failure); throw failure; }
    return;
  }
  if (!state.running || state.runId !== job.runId || (job.attemptId && state.attemptId !== job.attemptId)) {
    const stopped = stepError('Stopped', 'stopped'); abortJob(job, stopped); throw stopped;
  }
}

async function pageMessage(tabId, message, timeoutMs = 15000) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(stepError('Page did not respond', 'page_unresponsive')), Math.max(1, timeoutMs)); });
  try {
    const response = await Promise.race([chrome.tabs.sendMessage(tabId, message, { frameId: 0 }), timeout]);
    if (!response?.ok) throw stepError(response?.error || 'Page did not respond', response?.errorType, { dispatched: response?.dispatched });
    return response;
  } finally { clearTimeout(timer); }
}

async function waitForPage(job, step, notBefore = 0) {
  const timeoutMs = step.navigationTimeoutMs ?? 30000;
  const settleMs = step.settleMs ?? (step.action === 'click' || step.completion?.locator || step.completion?.selector ? 0 : 350);
  const deadline = Date.now() + timeoutMs;
  let lastUrl = '', stableSince = Date.now(), pageReady = false;
  while (Date.now() < deadline) {
    await checkRunning(job);
    const tab = await chrome.tabs.get(job.tabId);
    pageReady = false;
    if (tab.url !== lastUrl || tab.status !== 'complete') { lastUrl = tab.url; stableSince = Date.now(); }
    if (tab.status === 'complete') {
      let ready;
      try { ready = await pageMessage(job.tabId, { type: 'ready' }); }
      catch {
        // Existing tabs may predate extension installation/reload.
        try { await chrome.scripting.executeScript({ target: { tabId: job.tabId }, files: ['content.js'] }); } catch { /* Retry until timeout. */ }
      }
      pageReady = ready?.readyState === 'complete';
      if (pageReady && Date.now() >= notBefore &&
          Date.now() - stableSince >= settleMs && ready.quietForMs >= settleMs) return;
    }
    await sleepJob(job, 100);
  }
  if (pageReady && settleMs > 0) throw stepError(`Page DOM did not settle for ${settleMs} ms within ${timeoutMs} ms. Set settleMs to 0 or use a completion locator.`, 'navigation_timeout');
  throw stepError(`Page did not finish loading within ${timeoutMs} ms`, 'navigation_timeout');
}

// One probe of the completion condition; never throws for transient page replacement.
const TRANSIENT_PAGE = /context|closed|Receiving end|message port|Could not establish|did not respond|No content script/i;
async function probeCompletion(job, step) {
  try { return await pageMessage(job.tabId, { type: 'conditionStatus', condition: step.completion, token: step.token }); }
  catch (error) { if (!TRANSIENT_PAGE.test(error.message)) throw error; return { satisfied: false, reason: 'trang đang tải lại' }; }
}

async function waitForCompletion(job, step, baseline) {
  const timeoutMs = completionTimeout(step);
  const deadline = Date.now() + timeoutMs;
  let reason = '';
  let armed = !baseline?.satisfied;
  while (Date.now() < deadline) {
    await waitForPage(job, { navigationTimeoutMs: Math.max(1, deadline - Date.now()), settleMs: 0 });
    const result = await probeCompletion(job, step);
    if (result.satisfied && (armed || result.observed)) {
      if (step.completion.reelLink && !result.publicationUrl) throw stepError('Thiếu liên kết bài đăng', 'missing_post_link');
      job.publicationUrl = result.publicationUrl;
      return;
    }
    if (result.satisfied === false && result.matched !== undefined) armed = true;
    reason = armed ? result.reason || '' : 'điều kiện đã có trước khi gửi thao tác';
    await sleepJob(job, 150);
  }
  throw stepError(`Completion condition timed out after ${timeoutMs} ms: ${step.completion.locator || step.completion.selector}${reason ? ` (${reason})` : ''}`, 'completion_timeout');
}

async function waitForMedia(job, step) {
  const deadline = Date.now() + completionTimeout(step);
  let status = {};
  while (Date.now() < deadline) {
    await checkRunning(job);
    try {
      status = await pageMessage(job.tabId, { type: 'uploadStatus', token: step.token }, Math.max(1, deadline - Date.now()));
    } catch (error) {
      if (!TRANSIENT_PAGE.test(error.message)) throw error;
      status = {};
    }
    if (status.rejected) throw stepError('Website từ chối file: ' + status.reason, 'upload_rejected');
    if (status.satisfied) return;
    await sleepJob(job, 150);
  }
  throw status.identified
    ? stepError('Website xử lý quá hạn: ' + status.reason, 'upload_processing_timeout')
    : stepError('Chưa xác định được mục media của file đã chọn trong lượt upload này', 'upload_outcome_unknown');
}

function preflight(step) {
  const bad = message => { throw stepError(message, 'config'); };
  // The agent supplies the verified final title-only path after download publication.
  if (step.action === 'upload' && (!step.filePath || step.filePath.startsWith('clip:') || /\.(part|ytdl|tmp)$/i.test(step.filePath) || /\{\{\s*download_[a-z_]+\s*\}\}/.test(step.filePath))) bad('Upload requires a resolved final video path from the agent');
  if (step.action === 'upload' && [step.pageId, step.pageName, step.pageUrl, step.platform].some(value => typeof value === 'string' && /\{\{\s*[a-zA-Z_][a-zA-Z0-9_]*\s*\}\}/.test(value))) bad('Upload page metadata must be resolved by the agent before selecting the file');
  if (['downloadVideo', 'splitVideo'].includes(step.action)) bad(step.action + ' runs in the local agent. Restart node local-agent.js.');
  if (step.action === 'closeTab' && !Number.isInteger(step.closeTabId)) bad('Không tìm thấy tab do bước Mở URL tạo trong lượt chạy này.');
  if (step.action === 'openUrl') {
    const url = new URL(step.url);
    if (!['http:', 'https:'].includes(url.protocol)) bad('openUrl requires http or https');
  }
}

// One attempt. Sets job.dispatched as soon as an input that could have a side effect may have reached the page.
async function attempt(job, step) {
  job.dispatched = false;
  let baseline;
  if (step.action === 'closeTab') {
    await checkRunning(job, true);
    job.dispatched = true;
    await chrome.tabs.remove(step.closeTabId);
    if (job.tabId === step.closeTabId) job.tabId = null;
    return false;
  }
  if (step.action === 'openUrl') {
    const url = new URL(step.url);
    job.dispatched = true;
    job.tabId = (await chrome.tabs.create({ url: url.href, active: true })).id;
    await waitForPage(job, step);
  } else {
    if (job.tabId === null || job.tabId === undefined) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const tab = tabs.find(tab => /^https?:/.test(tab.url || '') && !tab.url.startsWith(base));
      if (!tab) throw stepError('Open a target tab in this profile, or start the scenario with openUrl', 'config');
      job.tabId = tab.id;
    }
    await waitForPage(job, { navigationTimeoutMs: step.navigationTimeoutMs, settleMs: 0 });
    await checkRunning(job, true);
    job.actionUrl = (await chrome.tabs.get(job.tabId)).url || '';
    if (step.bindMedia || step.verifyText || step.completion?.mediaScope || step.completion?.reelLink || step.completion?.replacement) {
      const bridge = await pageMessage(job.tabId, { type: 'ready' });
      if (bridge.bridgeVersion !== 5) throw stepError('Tải lại trang đích để cập nhật extension 5.0', 'config');
    }
    if (step.attemptId && ['click', 'upload'].includes(step.action)) {
      await call('/attempt/prepare', { runId: job.runId, id: step.id, attemptId: step.attemptId, tabId: job.tabId, url: job.actionUrl }, job.client);
    }
    // Content-script actions can run up to the step budget; ready/probe messages keep the short default.
    const remaining = job.deadline ? Math.max(1000, job.deadline - Date.now()) : 600000;
    if (step.action === 'click' && hasResultCondition(step)) baseline = await probeCompletion(job, step);
    if (step.sideEffect === 'menu' && baseline?.satisfied) return true;
    if (step.action === 'click') {
      const locateUntil = Date.now() + Math.min(step.timeoutMs || 10000, remaining);
      let started;
      for (;;) {
        const timeoutMs = Math.max(1, locateUntil - Date.now());
        const point = await pageMessage(job.tabId, { type: 'clickPoint', step: { ...step, timeoutMs }, runId: job.runId }, timeoutMs + 250);
        try {
          await input(job.tabId, { kind: 'click', clickId: point.clickId }, job, () => {
            started = Date.now();
            job.dispatched = true;
          });
          break;
        } catch (error) {
          if (error.type !== 'target_changed' || job.dispatched || Date.now() >= locateUntil) throw error;
        }
      }
      // Observe delayed navigation and tabs opened by the click in the worker,
      // which survives destruction of the old document.
      await sleepJob(job, 500);
      const opened = newTabs.get(job.tabId);
      if (opened && opened.at >= started) job.tabId = opened.id;
      await waitForPage(job, step, started + 500);
    } else {
      try {
        const reply = await pageMessage(job.tabId, { type: 'execute', step, runId: job.runId }, remaining);
        if (step.verifyText && !reply.textVerified) throw stepError('Thiếu xác nhận nội dung', 'text_mismatch', { dispatched: true });
      }
      catch (error) {
        // A missing reply leaves dispatch unknown and must not trigger another upload.
        job.dispatched = error.dispatched ?? null;
        throw error;
      } finally {
        if (step.action === 'upload') await clearChooser(job.tabId).catch(() => {});
      }
      job.dispatched = true;
    }
  }
  if (hasResultCondition(step)) {
    if (step.action === 'upload') await waitForMedia(job, step);
    else await waitForCompletion(job, step, baseline);
    await checkRunning(job, true);
    return true;
  }
  if (step.completion?.state === 'appearedThenHidden') await waitForCompletion(job, step);
  await checkRunning(job, true);
  return step.action === 'type' && step.verifyText === true;
}

// Retry only when it cannot cause a duplicate effect:
//  - nothing was dispatched (element not found yet, page busy), or
//  - the action is idempotent (waitFor, setDate/Time, type with clear) .
// After possible dispatch, check completion before retrying an idempotent action.
async function execute(job, step) {
  job.token = step.token;
  job.retryProofStep = step.requireRetryProof ? step : null;
  job.selectedFile = null;
  job.publicationUrl = undefined;
  preflight(step);
  const { attempts: extra, delayMs } = retryConfig(step);
  for (let attempts = 1; ; attempts++) {
    try {
      await checkRunning(job, true);
      const confirmed = await attempt(job, step);
      return { attempts, confirmed, ...(job.publicationUrl && { publicationUrl: job.publicationUrl }), stage: stageFor(step, confirmed), selectedFile: job.selectedFile };
    } catch (error) {
      error = job.abortReason || error;
      const failure = classify(error, step, job.dispatched);
      Object.assign(failure, { attempts });
      if (attempts > extra || !failure.retryable) throw Object.assign(error, { details: failure });
      if (job.dispatched !== false && hasResultCondition(step)) {
        try {
          if ((await probeCompletion(job, step)).satisfied) return { attempts, confirmed: true, stage: stageFor(step, true) };
        } catch { /* Fall through to another attempt. */ }
      }
      try { await sleepJob(job, delayMs); }
      catch (stopped) { throw Object.assign(stopped, { details: { ...classify(stopped, step, job.dispatched), attempts } }); }
    }
  }
}

async function inspectAttempt(job, step) {
  job.token = step.token;
  await checkRunning(job, true);
  if (!Number.isInteger(job.tabId) || !step.originUrl) return { observation: 'unknown' };
  const tab = await chrome.tabs.get(job.tabId);
  if (new URL(tab.url).origin !== new URL(step.originUrl).origin) return { observation: 'unknown' };
  if (step.reconcile?.url) return { observation: tab.url === step.reconcile.url ? 'satisfied' : 'unknown', evidence: tab.url, stage: step.completion?.stage };
  await waitForPage(job, { navigationTimeoutMs: step.timeoutMs || 10000, settleMs: 0 });
  const reply = await pageMessage(job.tabId, { type: 'inspectAttempt', step });
  return { observation: reply.observation, evidence: reply.evidence, publicationUrl: step.completion?.reelLink ? reply.evidence : undefined, stage: step.completion?.stage };
}

async function poll() {
  if (polling || activeJob) return;
  polling = true;
  try {
    const client = await identity();
    const receiptKey = 'workflowReceipt:' + client.profile;
    const pending = (await chrome.storage.local.get(receiptKey))[receiptKey];
    if (pending) {
      await call('/result', pending, client);
      await chrome.storage.local.remove(receiptKey);
    }
    const pick = await call('/pick/next', {}, client);
    if (pick.active) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const tab = tabs.find(tab => /^https?:/.test(tab.url || '') && !tab.url.startsWith(base));
      if (tab && (lastPick?.id !== pick.id || lastPick?.tabId !== tab.id || lastPick?.profile !== client.profile)) {
        await pageMessage(tab.id, { type: 'startPicker', id: pick.id });
        lastPick = { id: pick.id, tabId: tab.id, profile: client.profile, client };
      }
      return;
    }
    if (lastPick) {
      try { await pageMessage(lastPick.tabId, { type: 'cancelPicker', id: lastPick.id }); } catch { /* The picked tab may have navigated. */ }
      lastPick = null;
    }
    const next = await call('/next', { stepProtocol: 2, workerId, bridgeVersion: 5, engineV6: 1, recorderV6: 1, visualV6: 1 }, client);
    if (next.v6) {
      try { await runV6Command(next.v6, client, workerId, call); }
      finally { setTimeout(() => { void poll(); }, 60); }
      return;
    }
    if (next.errorPromptId && next.errorPromptId !== shownErrorPrompt) {
      const dashboards = await chrome.tabs.query({ url: base + '/*' });
      if (!dashboards.length) await chrome.windows.create({ url: base + '/', type: 'popup', focused: false, width: 920, height: 720 });
      shownErrorPrompt = next.errorPromptId;
    }
    if (next.paused || !next.step) return;
    if (!next.step.token || !Number.isFinite(next.step.budgetMs)) {
      await call('/result', { ok: false, id: next.step.id, runId: next.runId, error: 'Khởi động lại agent phiên bản hỗ trợ extension 4.3.' }, client);
      return;
    }
    const budgetMs = next.step.budgetMs;
    // The agent owns the step budget. The extension stops 10 s earlier, so its descriptive error
    // (and the result) reaches the agent before the agent's own deadline fires.
    const job = { client, runId: next.runId, tabId: next.tabId, attemptId: next.step.attemptId, abort: new AbortController(), budgetMs, stateFailures: 0, dispatched: false,
      deadline: budgetMs ? Date.now() + Math.max(5000, budgetMs - 10000) : 0 };
    activeJob = job;
    const keepAlive = setInterval(() => { checkRunning(job, true).catch(error => abortJob(job, error)); }, 1000);
    let result;
    try {
      const outcome = next.step.mode === 'inspect' ? await inspectAttempt(job, next.step) : await execute(job, next.step);
      let pageUrl = '';
      if (next.step.action !== 'closeTab') { try { pageUrl = (await chrome.tabs.get(job.tabId)).url || ''; } catch { /* Tab may be gone; the step itself succeeded. */ } }
      result = { ok: true, actionUrl: job.actionUrl || '', pageUrl, ...outcome };
    } catch (error) {
      const details = error.details || classify(error, next.step, job.dispatched);
      result = { ok: false, status: details.unverified ? 'unverified' : 'failed', errorType: details.type, attempts: details.attempts || 1,
        dispatched: details.dispatched, selectedFile: job.selectedFile, stage: job.selectedFile ? 'file_selected' : undefined,
        actionUrl: job.actionUrl || '', error: String(error.message || error) };
    }
    finally {
      job.finished = true;
      clearInterval(keepAlive);
      if (['upload', 'click'].includes(next.step.action) && job.tabId != null) {
        chrome.tabs.sendMessage(job.tabId, { type: 'endWatch', token: next.step.token, review: result?.status === 'unverified' }, { frameId: 0 }).catch(() => {});
      }
    }
    const receipt = { ...result, runId: job.runId, id: next.step.id, token: next.step.token, attemptId: job.attemptId, tabId: job.tabId };
    await chrome.storage.local.set({ [receiptKey]: receipt });
    // Retry acknowledgement without repeating a potentially destructive action.
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await call('/result', receipt, client, 10000);
        await chrome.storage.local.remove(receiptKey);
        break;
      } catch (error) { if (attempt === 5) throw error; await sleep(500 * (attempt + 1)); }
    }
  } catch (error) { console.warn('Local agent:', error.message); }
  finally { activeJob = null; polling = false; }
}

async function input(tabId, message, job, markDispatched) {
  const target = { tabId };
  if (!debuggerTabs.has(tabId)) {
    const targets = await chrome.debugger.getTargets();
    let ours = false;
    if (targets.some(item => item.tabId === tabId && item.attached)) {
      // The attached flag may describe another CDP client, including DevTools.
      try { await chrome.debugger.sendCommand(target, 'Runtime.getIsolateId'); ours = true; }
      catch { /* Attach our own session below. */ }
    }
    if (!ours) await chrome.debugger.attach(target, '1.3');
    debuggerTabs.add(tabId);
  }
  const command = (method, params) => chrome.debugger.sendCommand(target, method, params);
  if (message.kind === 'prepareUpload') {
    await command('Page.enable', {});
    await command('Page.setInterceptFileChooserDialog', { enabled: true });
    fileChoosers.set(tabId, null);
  } else if (message.kind === 'chooserStatus') {
    return { ok: true, opened: Boolean(fileChoosers.get(tabId)) };
  } else if (message.kind === 'cancelUpload') {
    await clearChooser(tabId);
  } else if (message.kind === 'wheel') {
    await command('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: message.x, y: message.y,
      deltaX: 0, deltaY: message.pixels
    });
  } else if (message.kind === 'click') {
    await checkRunning(job);
    const point = message.clickId
      ? await pageMessage(tabId, { type: 'validateClick', clickId: message.clickId }, 1500)
      : message;
    const mouse = type => command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
    try {
      if (job.abort.signal.aborted) throw abortError(job);
      markDispatched();
      try { await mouse('mousePressed'); }
      finally { await mouse('mouseReleased'); }
    } finally {
      if (message.clickId) {
        let result;
        try { result = await pageMessage(tabId, { type: 'finishClick', clickId: message.clickId }, 1000); }
        catch (error) {
          // A successfully delivered click can navigate away before it replies.
          if (!TRANSIENT_PAGE.test(error.message)) throw error;
        }
        if (result?.clicked === false) throw stepError('The browser did not deliver the click to the intended element', 'click_not_observed');
      }
    }
  } else if (message.kind === 'text') {
    if (/\{\{\s*[a-zA-Z_][a-zA-Z0-9_]*\s*\}\}/.test(message.text)) throw new Error('Biến chưa được truy xuất. Khởi động lại node local-agent.js và kiểm tra giá trị biến trước khi chạy.');
    if (message.clear) {
      // Browser editing preserves input/beforeinput events for rich text editors.
      await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
      await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 0, windowsVirtualKeyCode: 65 });
      await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    }
    await command('Input.insertText', { text: message.text });
  } else if (message.kind === 'upload') {
    await selectFile(tabId, command, message, job, markDispatched);
    job.selectedFile = message.filePath;
  }
  return { ok: true };
}

async function clearChooser(tabId) {
  if (fileChoosers.delete(tabId)) {
    await chrome.debugger.sendCommand({ tabId }, 'Page.setInterceptFileChooserDialog', { enabled: false });
  }
}

async function selectFile(tabId, command, message, job, markDispatched) {
  const changed = () => stepError('File input changed before the file was sent', 'target_changed');
  const chooser = fileChoosers.get(tabId);
  let node;
  if (chooser?.backendNodeId) node = { backendNodeId: chooser.backendNodeId };
  else if (chooser || message.chooserOpened || !message.selector) throw changed();
  else {
    const { root } = await command('DOM.getDocument', { depth: 0 });
    const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector: message.selector });
    if (!nodeId) throw changed();
    node = { nodeId };
  }
  let inputId, watchId;
  const runOn = (objectId, fn, args = [], returnByValue = true) => command('Runtime.callFunctionOn', {
    objectId, functionDeclaration: fn.toString(), arguments: args.map(value => ({ value })), returnByValue
  });
  try {
    try { inputId = (await command('DOM.resolveNode', node)).object.objectId; }
    catch (error) {
      if (/node|context|document/i.test(error.message)) throw changed();
      throw error;
    }
    const expected = message.filePath.split(/[\\/]/).pop();
    const watch = await runOn(inputId, function (expected, selector, size) {
      if (!this.isConnected || this.type !== 'file' || this.matches(':disabled') || (selector && !this.matches(selector))) return null;
      const input = this;
      const win = input.ownerDocument.defaultView;
      const matchesFile = () => input.files?.length === 1 && input.files[0].name === expected &&
        input.files[0].size > 0 && (size == null || input.files[0].size === size);
      const alreadySelected = matchesFile();
      let observed = false;
      const observe = event => { if (event.target === input && matchesFile()) observed = true; };
      win.addEventListener('input', observe, true);
      win.addEventListener('change', observe, true);
      return {
        selected: () => observed || (!alreadySelected && input.isConnected && matchesFile()),
        dispose() {
          win.removeEventListener('input', observe, true);
          win.removeEventListener('change', observe, true);
        }
      };
    }, [expected, chooser ? null : message.selector, message.fileSize ?? null], false);
    watchId = watch.result?.objectId;
    if (!watchId) throw changed();
    if (job.abort.signal.aborted) throw abortError(job);
    if (job.retryProofStep) {
      const proof = await pageMessage(tabId, { type: 'inspectAttempt', step: job.retryProofStep });
      if (proof.observation !== 'safe_to_retry' || proof.evidence !== job.retryProofStep.reconcile.value)
        throw stepError('Trạng thái cho phép gửi lại file đã thay đổi', 'retry_proof_changed');
    }
    markDispatched();
    await command('DOM.setFileInputFiles', { objectId: inputId, files: [message.filePath] });
    const checked = await runOn(watchId, function () { return this.selected(); });
    if (checked.result?.value !== true) throw stepError('Chrome did not verify a new file selection', 'file_selection_unverified');
  } finally {
    if (watchId) {
      await runOn(watchId, function () { this.dispose(); }).catch(() => {});
      await command('Runtime.releaseObject', { objectId: watchId }).catch(() => {});
    }
    if (inputId) await command('Runtime.releaseObject', { objectId: inputId }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.tab) return;
  let dispatched = false;
  (async () => {
    try {
      if (message.type === 'wake') { void poll(); return { ok: true }; }
      if (message.type === 'pickResult') {
        if (!lastPick || lastPick.tabId !== sender.tab.id || lastPick.id !== message.payload.id) throw new Error('Stale picker result');
        return await call('/pick/result', message.payload, lastPick.client);
      }
      if (message.type === 'state') return await call('/state', {});
      if (message.type === 'input') {
        if (!activeJob || activeJob.finished || activeJob.token !== message.token || activeJob.runId !== message.runId || activeJob.tabId !== sender.tab.id) throw new Error('Stale or stopped action');
        if (message.kind !== 'cancelUpload') await checkRunning(activeJob);
        return await input(sender.tab.id, message, activeJob, () => { dispatched = true; });
      }
      return { ok: false, error: 'Unknown message' };
    } catch (error) {
      return { ok: false, error: String(error.message || error), errorType: error.type, dispatched };
    }
  })().then(sendResponse);
  return true;
});

chrome.runtime.onInstalled.addListener(() => { void chrome.runtime.openOptionsPage(); void poll(); });
chrome.runtime.onStartup.addListener(() => { void poll(); });
chrome.storage.onChanged.addListener(() => { void poll(); });
chrome.alarms.create('agent-poll', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { void poll(); });
setInterval(() => { void poll(); }, 700);
void poll();
