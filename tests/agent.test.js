const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createScenarioStore, stepBudget } = require('../local-workflow-agent/src/workflow/scenario-store');
const { createWorkflows } = require('../local-workflow-agent/src/workflow/workflows');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
const video = path.join(dir, 'a.mp4'); fs.writeFileSync(video, 'x');
const store = createScenarioStore(dir);
const prep = step => store.prepareStep(step);

function harness(steps) {
  const recorded = [];
  const wf = createWorkflows({ scenarios: store, defaultProfile: 'Default', profiles: () => [{ directory: 'Default' }],
    openProfile: async () => {}, openFolder: async () => {}, downloadVideo: async () => { throw new Error('n/a'); },
    activity: { saveRun() {}, readRun: () => null, onPageRemap() {}, recordUpload: (...a) => { recorded.push(a); return {}; },
      registerFile: async () => ({ asset_id: 'x' }), recordUploadAttempt() {} } });
  wf.start('Default', { name: 't', steps });
  const s = wf.session('Default');
  wf.connect({ profile: 'Default', clientId: 'c' });
  return { wf, s, recorded };
}
const click = (extra = {}) => ({ action: 'click', locator: 'Next', ...extra });
const tick = () => new Promise(r => setImmediate(r));

test('validateStep: legacy partial completion is dropped WITH a warning', () => {
  const step = prep({ action: 'click', locator: 'a', completion: { state: 'visible' } });
  assert.equal(step.completion, undefined);
  assert.match(step.warnings[0], /completion chưa có locator/);
});
test('validateStep: legacy full completion untouched, no warnings', () => {
  const step = prep({ action: 'click', locator: 'a', completion: { locator: 'b', state: 'visible' } });
  assert.deepEqual(step.completion, { locator: 'b', state: 'visible' });
  assert.equal(step.warnings, undefined);
});
test('validateStep: new completion fields need a locator, are range-checked', () => {
  assert.throws(() => prep({ action: 'click', locator: 'a', completion: { timeoutMs: 5000 } }), /thiếu locator/);
  assert.throws(() => prep({ action: 'click', locator: 'a', completion: { locator: 'b', timeoutMs: 3600001 } }), /timeoutMs/);
  assert.throws(() => prep({ action: 'click', locator: 'a', completion: { locator: 'b', stage: 'nope' } }), /stage/);
  assert.equal(prep({ action: 'click', locator: 'a', completion: { locator: 'b', timeoutMs: '900000', stage: 'published' } }).completion.timeoutMs, 900000);
  assert.throws(() => prep({ action: 'click', locator: 'a', timeoutMs: 3600001 }), /Invalid timeoutMs/);
  assert.throws(() => prep({ action: 'click', locator: 'a', retry: { attempts: 6 } }), /retry.attempts/);
  assert.throws(() => prep({ action: 'click', locator: 'a', onError: 'ignore' }), /onError/);
});
test('upload without completion warns that only file selection is confirmed', () => {
  const step = prep({ action: 'upload', locator: 'x', filePath: video });
  assert.match(step.warnings.join(' '), /hỏi cách xử lý nếu chưa xác minh/);
  assert.equal(prep({ action: 'upload', locator: 'x', filePath: video, completion: { locator: 'y', stage: 'uploaded' } }).warnings, undefined);
});
test('budget: covers legacy worst case, completion timeout and retries', () => {
  const legacy = s => (s.timeoutMs || 10000) + (s.navigationTimeoutMs || 30000) + (s.waitAfterMs || 0) + (s.times || 1) * (s.intervalMs || 2500) + 30000;
  assert.ok(stepBudget(click()) >= legacy(click()));
  const big = click({ completion: { locator: 'ok', timeoutMs: 900000 } });
  assert.ok(stepBudget(big) > 900000);
  const retried = click({ retry: { attempts: 2, delayMs: 5000 } });
  assert.ok(stepBudget(retried) > 3 * (stepBudget(click()) - 30000));
});

test('next() hands out a budget and token; extension deadline is derived from it', () => {
  const { wf, s } = harness([click({ completion: { locator: 'ok', timeoutMs: 600000 } })]);
  const answer = wf.next(s, 1);
  assert.ok(answer.step.token && answer.step.budgetMs > 600000);
  assert.equal(s.steps[0].timeouts.completionMs, 600000);
});
test('result with a stale token or stale runId is ignored', () => {
  const { wf, s } = harness([click(), click()]);
  const a = wf.next(s, 1);
  wf.result(s, { ok: true, runId: a.runId, id: 0 });
  assert.equal(s.inFlight, true);
  wf.result(s, { ok: true, runId: a.runId, id: 0, token: 'old' });
  assert.equal(s.index, 0); assert.equal(s.inFlight, true);
  wf.result(s, { ok: true, runId: 'other', id: 0, token: a.step.token });
  assert.equal(s.index, 0);
});
test('a late result after Stop cannot advance a new run', () => {
  const { wf, s } = harness([click(), click()]);
  const a = wf.next(s, 1);
  wf.stop('Default');
  wf.start('Default', { name: 't2', steps: [click(), click()] });
  wf.result(s, { ok: true, runId: a.runId, id: 0, token: a.step.token });
  assert.equal(s.index, 0);
});
test('definite failure pauses the run with error type and attempts recorded', () => {
  const { wf, s } = harness([click(), click()]);
  const a = wf.next(s, 1);
  wf.result(s, { ok: false, status: 'failed', errorType: 'element_not_found', attempts: 3, runId: a.runId, id: 0, token: a.step.token, error: 'Element not found' });
  const st = wf.status('Default');
  assert.equal(st.confirmation.kind, 'stepError'); assert.equal(st.errorType, 'element_not_found');
  assert.equal(st.steps[0].attempts, 3); assert.equal(st.steps[0].verification, 'failed'); assert.equal(st.steps[0].state, 'failed');
});
test('onError:continue skips a definite failure and runs the next step', async () => {
  const { wf, s } = harness([click({ onError: 'continue' }), click()]);
  const a = wf.next(s, 1);
  wf.result(s, { ok: false, errorType: 'element_not_found', dispatched: false, runId: a.runId, id: 0, token: a.step.token, error: 'x' });
  await tick();
  assert.equal(s.running, true); assert.equal(s.index, 1);
  assert.equal(s.steps[0].continued, true); assert.equal(s.steps[0].state, 'failed');
});
test('unverified prompts before continuing even with onError:continue', () => {
  const { wf, s } = harness([click({ onError: 'continue' }), click()]);
  const a = wf.next(s, 1);
  wf.result(s, { ok: false, status: 'unverified', errorType: 'completion_timeout', dispatched: true, runId: a.runId, id: 0, token: a.step.token, error: 'Completion timed out' });
  const st = wf.status('Default');
  assert.equal(st.paused, true); assert.equal(st.errorType, 'unverified');
  assert.equal(st.steps[0].state, 'unverified'); assert.equal(st.steps[0].dispatched, true);
  assert.match(st.error, /Kết quả chưa xác định/);
});
test('agent-side timeout of a click is unverified; of a waitFor is a plain failure', () => {
  for (const [step, expected] of [[click(), 'unverified'], [{ action: 'waitFor', locator: 'x' }, 'failed']]) {
    const { wf, s } = harness([step]);
    wf.next(s, 1); s.deadline = Date.now() - 1; wf.expire();
    assert.equal(wf.status('Default').steps[0].verification, expected);
    assert.equal(wf.status('Default').errorType, expected === 'unverified' ? 'unverified' : 'agent_timeout');
  }
});
test('selected file is recorded but an unverified upload stops before the next step', async () => {
  const { wf, s, recorded } = harness([{ action: 'upload', locator: 'x', filePath: video }, click()]);
  await tick(); await tick();
  const a = wf.next(s, 1);
  wf.result(s, { ok: true, stage: 'file_selected', confirmed: false, attempts: 1, runId: a.runId, id: 0, token: a.step.token });
  const st = wf.status('Default');
  assert.equal(st.steps[0].stage, 'file_selected'); assert.equal(st.steps[0].verification, 'unverified');
  assert.equal(st.steps[0].state, 'unverified');
  assert.equal(st.steps[1].state, 'pending');
  assert.equal(st.paused, true);
  assert.equal(recorded[0][2].confirmed, false);
});
test('a legacy ok response without confirmed click pauses the run', () => {
  const { wf, s } = harness([click(), click()]);
  const a = wf.next(s, 1);
  wf.result(s, { ok: true, confirmed: false, runId: a.runId, id: 0, token: a.step.token });
  const st = wf.status('Default');
  assert.equal(st.steps[0].state, 'unverified');
  assert.equal(st.steps[1].state, 'pending');
  assert.equal(st.paused, true);
});
test('retry issues a fresh dispatch and a stale prompt cannot advance it', async () => {
  const { wf, s } = harness([click(), click()]);
  const first = wf.next(s, 1);
  wf.result(s, { runId: first.runId, id: 0, token: first.step.token, ok: false, dispatched: false, error: 'fixture' });
  const { id, executionId } = s.confirmation;
  wf.resolveConfirmation(s.profile, executionId, id, 'retry');
  assert.throws(() => wf.resolveConfirmation(s.profile, executionId, id, true));
  await tick();
  const second = wf.next(s, 1);
  assert.equal(second.step.id, 0);
  assert.notEqual(second.step.token, first.step.token);
  wf.result(s, { runId: first.runId, id: 0, token: first.step.token, ok: true });
  assert.equal(s.inFlight, true);
  wf.result(s, { runId: second.runId, id: 0, token: second.step.token, ok: false, error: 'again' });
  assert.throws(() => wf.resolveConfirmation(s.profile, executionId, s.confirmation.id, true, 'remote'));
  wf.resolveConfirmation(s.profile, executionId, s.confirmation.id, false, 'remote');
  await tick();
  assert.equal(s.index, 0);
  assert.deepEqual(s.steps[0].decisions.map(d => d.proceed), ['retry', false]);
});

test('timeout stops after 30 seconds and preserves the unverified outcome', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { wf, s } = harness([click(), click()]);
  const job = wf.next(s, 1);
  wf.result(s, { runId: job.runId, id: 0, token: job.step.token, status: 'unverified', ok: false });
  t.mock.timers.tick(29999);
  assert.equal(wf.next(s, 1).step, null);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(wf.next(s, 1).step, null);
  assert.equal(s.running, false);
  assert.equal(s.outcome, 'failed');
  assert.equal(s.steps[0].state, 'unverified');
  assert.equal(s.steps[0].decisions[0].source, 'timeout');
});

test('old scenario JSON (no new fields) still prepares and dispatches unchanged', () => {
  const { wf, s } = harness([{ action: 'click', locator: 'Next', timeoutMs: 5000 }]);
  const a = wf.next(s, 1);
  assert.equal(a.step.locator, 'Next'); assert.equal(a.step.retry, undefined); assert.equal(a.step.onError, undefined);
});

test('overall deadline after handing off a click records an unknown dispatch', () => {
  const { wf, s } = harness([click()]);
  wf.next(s, 1); s.runDeadline = Date.now() - 1; wf.expire();
  assert.equal(s.steps[0].state, 'unverified');
  assert.equal(s.steps[0].dispatched, null);
  assert.equal(s.steps[0].error_type, 'run_timeout');
});
test('optional step stops on configuration errors and unknown dispatch', () => {
  for (const details of [{ errorType: 'config', dispatched: false }, { errorType: 'element_not_found' }]) {
    const { wf, s } = harness([click({ onError: 'continue' }), click()]);
    const a = wf.next(s, 1);
    wf.result(s, { ...details, ok: false, token: a.step.token, id: 0, runId: a.runId });
    assert.equal(s.confirmation.kind, 'stepError');
    assert.equal(s.index, 0);
  }
});
test('legacy bridge cannot claim a step requiring the new protocol', () => {
  const { wf, s } = harness([click({ retry: { attempts: 1 } })]);
  assert.equal(wf.next(s).step, null);
  assert.equal(s.running, false);
});
test('upload with no asynchronous preparation is available on the first poll', () => {
  const wf = createWorkflows({
    scenarios: store, defaultProfile: 'Default', profiles: () => [{ directory: 'Default' }]
  });
  const session = wf.connect({ profile: 'Default', clientId: 'c' });
  wf.start('Default', { steps: [{ action: 'upload', selector: 'input', filePath: video }] });
  const { step } = wf.next(session, 1);
  assert.equal(step.filePath, video);
  assert.equal(step.selector, 'input');
  assert.equal(session.steps[0].file_path, video);
});
test('a source truncated between prepare and dispatch fails before the browser receives a step', async () => {
  const filePath = path.join(dir, 'truncated.mp4');
  fs.writeFileSync(filePath, 'video');
  const { wf, s } = harness([{ action: 'upload', filePath }, click()]);
  await tick();
  fs.truncateSync(filePath);
  assert.equal(wf.next(s, 1).step, null);
  assert.equal(s.steps[0].error_type, 'upload_source');
  assert.equal(s.steps[1].state, 'pending');
});
test('a generic success acknowledgement cannot complete an upload', async () => {
  const { wf, s } = harness([{ action: 'upload', filePath: video, completion: { selector: '.ready' } }, click()]);
  await tick();
  const { runId, step } = wf.next(s, 1);
  wf.result(s, { runId, id: step.id, token: step.token, ok: true, confirmed: true });
  assert.equal(s.steps[0].state, 'unverified');
  assert.equal(s.steps[1].state, 'pending');
});
const { createAttemptJournal } = require('../local-workflow-agent/src/workflow/attempt-journal');
const { DatabaseSync } = require('node:sqlite');

function durableRunner(filename) {
  const journal = createAttemptJournal(filename);
  const wf = createWorkflows({ journal, scenarios: store, defaultProfile: 'Default', profiles: () => [{ directory: 'Default' }] });
  const s = wf.connect({ profile: 'Default', clientId: 'bridge' });
  const dispatch = worker => wf.next(s, 2, worker).step;
  function reply(step, body) {
    wf.result(s, { runId: s.runId, id: step.id, attemptId: step.attemptId, token: step.token, ...body });
  }
  function prepare(step) {
    wf.prepareAttempt(s, { runId: s.runId, id: step.id, attemptId: step.attemptId, tabId: 7, url: 'https://example.test/editor' });
  }
  return { wf, s, dispatch, reply, prepare, close: journal.close };
}

test('restart after publish preparation restores a read-only attempt and fences the old receipt', () => {
  const filename = path.join(dir, 'publish.sqlite');
  const a = durableRunner(filename);
  const url = 'https://example.test/posts/p123';
  a.wf.start('Default', { steps: [{ action: 'click', target: '#publish', successCondition: { selector: '#posted' }, sideEffect: 'publish', reconcile: { url } }] });
  const first = a.dispatch('worker-a');
  assert.equal(first.selector, '#publish');
  a.prepare(first);
  a.close();
  const db = new DatabaseSync(filename);
  assert.equal(db.prepare('SELECT state FROM attempts WHERE attemptId=?').get(first.attemptId).state, 'prepared');
  db.close();
  const b = durableRunner(filename);
  try {
    const probe = b.dispatch('worker-b');
    assert.equal(probe.mode, 'inspect');
    assert.notEqual(probe.attemptId, first.attemptId);
    b.reply(first, { ok: true, confirmed: true });
    assert.equal(b.s.inFlight, true);
    b.reply(probe, { ok: true, tabId: 7, pageUrl: url, observation: 'satisfied' });
    assert.equal(b.s.outcome, 'succeeded');
  } finally { b.close(); }
});

test('new worker inspects a menu before the runner authorizes another click', () => {
  const a = durableRunner(':memory:');
  try {
    a.wf.start('Default', { steps: [{ action: 'click', target: '#menu', sideEffect: 'menu',
      successCondition: { selector: '#open' }, retry: { attempts: 1, delayMs: 0 } }] });
    const first = a.dispatch('w1');
    a.prepare(first);
    const probe = a.dispatch('w2');
    assert.equal(probe.mode, 'inspect');
    a.reply(probe, { ok: true, observation: 'closed', pageUrl: 'https://example.test/editor', tabId: 7 });
    const second = a.dispatch('w2');
    assert.equal(second.mode, 'execute');
    assert.equal(second.retry.attempts, 0);
    a.prepare(second);
    a.reply(first, { ok: true, confirmed: true });
    assert.equal(a.s.inFlight, true);
    a.reply(second, { ok: true, confirmed: true });
    assert.equal(a.s.steps[0].attempts, 2);
  } finally { a.close(); }
});

test('ambiguous media recovery never redispatches the upload', () => {
  const a = durableRunner(':memory:');
  try {
    a.wf.start('Default', { steps: [{ action: 'upload', filePath: video, target: '#file', retry: { attempts: 4 },
      reconcile: { selector: '.draft', value: 'draft-42', attribute: 'data-id', successSelector: '.processed' } }] });
    const first = a.dispatch('w1');
    a.prepare(first);
    const probe = a.dispatch('w2');
    a.reply(probe, { ok: true, observation: 'satisfied', evidence: 'other-draft', tabId: 7, pageUrl: 'https://example.test/editor' });
    assert.equal(a.s.steps[0].state, 'unverified');
    assert.equal(a.dispatch('w2'), null);
  } finally { a.close(); }
});
test('only a positive safe-retry observation on the bound draft authorizes another file assignment', () => {
  const a = durableRunner(':memory:');
  try {
    a.wf.start('Default', { steps: [{ action: 'upload', filePath: video, target: '#file', retry: { attempts: 1, delayMs: 0 },
      reconcile: { selector: '.draft', value: 'draft-42', attribute: 'data-id', successSelector: '.processed', retrySelector: '.empty-confirmed' } }] });
    const first = a.dispatch('w1');
    a.prepare(first);
    const probe = a.dispatch('w2');
    a.reply(probe, { ok: true, observation: 'safe_to_retry', evidence: 'draft-42', tabId: 7, pageUrl: 'https://example.test/editor' });
    const retry = a.dispatch('w2');
    assert.equal(retry.mode, 'execute');
    assert.equal(retry.requireRetryProof, true);
    assert.equal(retry.retry.attempts, 0);
  } finally { a.close(); }
});
test('publish preflight rejects incomplete or skippable prerequisites before dispatch', () => {
  const publish = click({ locator: 'Đăng', sideEffect: 'publish', completion: { selector: '#posted', stage: 'published' } });
  assert.throws(() => harness([click(), publish]), /điều kiện xác nhận/);
  assert.throws(() => harness([click({ locator: 'Đăng', completion: { selector: '#posted' } })]), /stage=published/);
  assert.throws(() => harness([click({ completion: { selector: '#ok' }, onError: 'continue' }), publish]), /bỏ qua/);
  assert.throws(() => harness([publish, click(), publish]), /điều kiện xác nhận/);
});

test('a missing extension between two steps triggers reconnect then stops at the bounded deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  let launches = 0;
  const wf = createWorkflows({ scenarios: store, defaultProfile: 'Default', profiles: () => [{ directory: 'Default' }],
    openProfile: async () => { launches++; } });
  const s = wf.connect({ profile: 'Default', clientId: 'bridge' });
  wf.start('Default', { steps: [click({ completion: { selector: '#next' } }), click()] });
  const first = wf.next(s, 1);
  wf.result(s, { ok: true, confirmed: true, token: first.step.token, id: 0, runId: first.runId });
  assert.equal(s.index, 1);
  t.mock.timers.tick(10001); wf.expire(); wf.expire();
  assert.equal(launches, 1);
  t.mock.timers.tick(60000); wf.expire();
  assert.equal(s.outcome, 'failed');
  assert.match(s.error, /60 giây/);
});

test('remote grace period cannot advance a failed step or authorize a second publish', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { wf, s } = harness([click({ sideEffect: 'publish', completion: { stage: 'published', selector: '#post' } })]);
  s.remote = true;
  const { runId, step } = wf.next(s, 2, 'worker');
  wf.prepareAttempt(s, { runId, id: 0, attemptId: step.token, tabId: 1, url: 'https://example.test/' });
  wf.result(s, { ok: false, status: 'unverified', dispatched: true, id: 0, runId, token: step.token, attemptId: step.token });
  assert.equal(s.confirmation.recoveryMode, 'stop');
  for (const choice of [true, 'retry']) assert.throws(() => wf.resolveConfirmation(s.profile, s.executionId, s.confirmation.id, choice, 'remote'));
  t.mock.timers.tick(33999);
  assert.equal(s.running, true);
  t.mock.timers.tick(1); await tick();
  assert.equal(s.outcome, 'failed');
  assert.equal(s.steps[0].attempts, 1);
  assert.equal(s.steps[0].state, 'unverified');
});

test('a late proof is tied to the original tab and token, and review never executes publish again', async () => {
  const publish = click({ locator: 'Đăng', sideEffect: 'publish', bindMedia: true, retry: { attempts: 2 },
    completion: { stage: 'published', selector: 'a', state: 'visible', reelLink: true } });
  const { wf, s } = harness([publish]);
  const pageUrl = s.currentUrl = 'https://example.test/editor';
  s.tabId = 7;
  const next = () => wf.next(s, 2, 'worker', 5).step;
  const reply = (step, body) => wf.result(s, { id: 0, runId: s.runId, token: step.token, attemptId: step.token, tabId: 7, pageUrl, ...body });
  const first = next();
  wf.prepareAttempt(s, { runId: s.runId, id: 0, attemptId: first.token, url: pageUrl, tabId: 7 });
  reply(first, { ok: false, status: 'unverified', dispatched: true, errorType: 'completion_timeout' });
  const check = next();
  assert.equal(check.mode, 'inspect');
  const url = 'https://example.test/reel/42';
  const proof = { ok: true, observation: 'satisfied', publicationUrl: url, evidence: url };
  reply(check, { ...proof, tabId: 8 });
  assert.equal(s.confirmation.recoveryMode, 'inspect');
  wf.resolveConfirmation(s.profile, s.executionId, s.confirmation.id, 'retry');
  await tick();
  const review = next();
  assert.equal(review.mode, 'inspect');
  assert.equal(review.proofToken, first.token);
  reply(review, proof);
  assert.equal(s.outcome, 'succeeded');
  assert.equal(s.steps[0].publicationUrl, url);
  assert.equal(s.steps[0].attempts, 1);
});

test('old bridge must not execute steps that require text verification', () => {
  const { wf, s } = harness([{ action: 'type', selector: 'textarea', verifyText: true, text: 'ok' }]);
  assert.equal(wf.next(s, 2, 'worker').step, null);
  assert.equal(s.outcome, 'failed');
  assert.match(s.error, /extension 5/);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
