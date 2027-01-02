// Unpacked MV3, a temporary Chrome profile and a real localhost agent. No external account.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'engine-mv3-'));
const profile = 'Profile 1', origin = 'https://fixture.test';
const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const base = 'http://127.0.0.1:' + port;
const extension = join(temp, 'extension');
const scenarios = join(temp, 'scenarios');
const metadata = join(temp, 'metadata');
let context, agent, logs = '';

function fixture(mode) {
  return `<!doctype html><meta charset="utf-8">
    <button onclick="window.wrong++">Tiếp</button>
    <section data-testid="draft-dialog" data-wf-entity="draft-1" data-wf-stage="EDIT">
      <h2 data-wf-marker="EDIT-panel">Video</h2>
      <button data-testid="stage-action" data-wf-action="navigate">Tiếp</button>
    </section>
    <script>
    const mode = ${JSON.stringify(mode)};
    const root = document.querySelector('section'), marker = root.querySelector('h2');
    const action = root.querySelector('button');
    window.clicks = []; window.wrong = 0;
    window.showReceipt = () => Object.assign(root.dataset, {
      wfReceipt: 'post-1', wfReceiptEntity: 'draft-1', wfIntent: mode, wfStep: 'published'
    });
    if (mode === 'duplicate') root.append(action.cloneNode(true));
    root.onclick = event => {
      if (event.target !== action) return;
      const stage = root.dataset.wfStage;
      window.clicks.push(stage);
      const next = stage === 'EDIT' && mode === 'indirect' ? 'DETAILS' :
        stage === 'REVIEW' ? 'PUBLISHED' : 'REVIEW';
      setTimeout(() => {
        root.dataset.wfStage = next;
        marker.dataset.wfMarker = next + '-panel';
        marker.textContent = next;
        if (next === 'REVIEW') {
          action.dataset.wfAction = 'publish';
          action.textContent = 'Đăng';
        }
        if (next === 'PUBLISHED') {
          action.remove();
          if (mode !== 'opaque') window.showReceipt();
        }
      }, 90);
    };
    </script>`;
}

try {
  mkdirSync(metadata);
  mkdirSync(scenarios);
  writeFileSync(join(metadata, 'Local State'), JSON.stringify({ profile: { info_cache: { [profile]: { name: 'Pilot' } } } }));
  writeFileSync(join(scenarios, 'wait.json'), JSON.stringify({ steps: [{ action: 'wait', ms: 1000 }] }));
  cpSync(join(root, 'chrome-reels-extension'), extension, { recursive: true });
  for (const name of ['background.js', 'options.js']) {
    const file = join(extension, name);
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('http://127.0.0.1:34719', base));
  }
  context = await chromium.launchPersistentContext(join(temp, 'chromium'), {
    // Use actual window metrics. Emulation from a second debugger session
    // conflicts with the extension's clipped screenshot on Chromium.
    channel: 'chromium', headless: true, viewport: null,
    args: ['--window-size=1360,900', '--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;
  agent = spawn(process.execPath, [join(root, 'local-agent.js'), '--daemon'], {
    cwd: temp, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, LOCAL_AGENT_ENV_FILE: join(temp, 'missing.env'), LOCAL_AGENT_DATA_DIR: join(temp, 'data'),
      LOCAL_AGENT_SCENARIOS_DIR: scenarios, MONGODB_URI: '', LOCAL_AGENT_PORT: String(port),
      CHROME_USER_DATA_DIR: metadata, CHROME_PROFILE: profile, LOCAL_AGENT_API_TOKEN: randomUUID(),
      LOCAL_AGENT_V6: '1', LOCAL_AGENT_V6_VISION: '1', LOCAL_AGENT_V6_EXTENSION_ID: extensionId, LOCAL_AGENT_V6_ORIGINS: origin
    }
  });
  agent.stdout.on('data', b => { logs += b; });
  agent.stderr.on('data', b => { logs += b; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base)).ok) break; } catch {}
    assert.equal(agent.exitCode, null, logs);
    await pause(50);
  }
  const post = async (route, body, session) => fetch(base + route, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(session && { 'x-local-agent-session': session }) },
    body: JSON.stringify(body)
  });
  assert.equal((await post('/api/v6/start', { profile })).status, 403);
  assert.equal((await post('/v6/result', { profile })).status, 403);
  await worker.evaluate(config => chrome.storage.local.set(config), { profile, clientId: randomUUID() });
  const ui = await context.newPage();
  await ui.goto(base + '/v6');
  const session = await ui.locator('meta[name=local-agent-session]').getAttribute('content');
  const page = await context.newPage();
  await page.route(origin + '/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: route.request().url() === origin + '/demo'
      ? readFileSync(join(root, 'packages/mv3-adapter/demo/index.html'), 'utf8')
      : fixture(new URL(route.request().url()).pathname.slice(1))
  }));
  ui.setDefaultTimeout(15000);
  await ui.waitForSelector('#connection[data-ready=true]');
  const ready = async () => {
    await ui.click('#prepare');
    await ui.waitForFunction(() => document.querySelector('#review').textContent.includes('Bản nháp draft-') ||
      document.querySelector('#notice').textContent);
    assert.equal(await ui.textContent('#notice'), '');
  };
  const finished = async expected => {
    await ui.waitForFunction(expected => !document.querySelector('#fields').disabled &&
      document.querySelector('#status').textContent.includes(expected), expected, { timeout: 20000 });
    assert.equal(await ui.textContent('#notice'), '');
  };
  assert.equal((await post('/api/v6/record-start', { profile })).status, 403);
  assert.equal((await post('/api/v6/recover', { profile })).status, 403);
  const valid = () => ui.waitForSelector('#validation[data-ok=true]');
  const record = async (mode, demo = false) => {
    await page.goto(origin + '/' + (demo ? 'demo' : mode));
    if (demo) await page.selectOption('#mode', mode);
    await ui.click('#record');
    await ui.waitForSelector('#recording');
    assert.equal(await ui.isEnabled('#prepare'), false);
    assert.equal(await page.getAttribute('section', 'data-wf-stage'), 'EDIT');
  };
  const clickTo = async stage => {
    await page.locator('section button').first().click();
    await page.waitForSelector('[data-wf-stage="' + stage + '"]');
  };
  const recorded = {};
  for (const mode of ['direct', 'indirect']) {
    const original = await ui.inputValue('#workflow');
    await record(mode, true);
    const blocked = await post('/api/run', { profile, name: 'wait' }, session);
    assert.match((await blocked.json()).error, /Engine v6/);
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'password';
      document.querySelector('section').append(input);
      const button = document.querySelector('section button');
      button.addEventListener('click', event => event.stopImmediatePropagation(), { capture: true, once: true });
      button.dispatchEvent(new MouseEvent('click'));
    });
    await page.fill('input[type=password]', 'never-collect-this');
    if (mode === 'indirect') await clickTo('DETAILS');
    await clickTo('REVIEW');
    await clickTo('PUBLISHED');
    await ui.click('#finish');
    await ui.waitForSelector('#suggestions');
    assert.equal(await ui.inputValue('#workflow'), original);
    assert.equal(await ui.isEnabled('#start'), false);
    await ui.click('#apply');
    await valid();
    const data = JSON.parse(await ui.inputValue('#workflow'));
    assert.doesNotMatch(JSON.stringify(data), /never-collect-this|draft-1|post-1/);
    const stages = mode === 'direct' ? ['EDIT','REVIEW','PUBLISHED'] : ['EDIT','DETAILS','REVIEW','PUBLISHED'];
    assert.deepEqual(data.steps.map(s => s.precondition.stage), stages.slice(0,-1));
    assert.deepEqual(data.steps.map(s => s.postcondition.semanticMarker), stages.slice(1).map(s => s + '-panel'));
    assert.deepEqual(data.steps.map(s => s.action.target.names[0]), mode === 'direct' ? ['Tiếp','Đăng'] : ['Tiếp','Tiếp','Đăng']);
    assert.equal(data.steps.at(-1).action.effect, 'irreversible');
    recorded[mode] = data;
    console.log('Recorded manual transitions', mode, data.steps.length);
  }
  await ui.click('#clone');
  await ui.waitForSelector('#steps [data-error=true]');
  assert.equal(await ui.isEnabled('#prepare'), false);
  await ui.click('#up');
  await ui.click('#down');
  await ui.click('#remove');
  await valid();
  await ui.click('#steps button >> nth=0');
  await ui.fill('#marker', '');
  await ui.waitForSelector('#marker[aria-invalid=true]');
  await ui.click('#save');
  await ui.reload();
  await ui.waitForSelector('#connection[data-ready=true]');
  await ui.click('#load');
  await ui.waitForSelector('#marker[aria-invalid=true]');
  assert.equal(await ui.isEnabled('#prepare'), false);
  await ui.fill('#marker', 'DETAILS-panel');
  await valid();
  assert.deepEqual(JSON.parse(await ui.inputValue('#workflow')), recorded.indirect);
  await page.goto(origin + '/demo');
  await page.selectOption('#mode', 'indirect');
  await ui.fill('#intent', await page.inputValue('#intent'));
  await ready();
  await ui.check('#approve');
  await ui.fill('#stepId', 'fix-id');
  await valid();
  assert.equal(await ui.isChecked('#approve'), false);
  assert.equal(await ui.isEnabled('#start'), false);
  await ui.fill('#stepId', 'details');
  assert.equal(await ui.inputValue('#buttonId'), 'stage-action');
  await ui.selectOption('#vision', 'required');
  await ui.fill('#beforeText', 'Editing');
  await ui.fill('#afterText', 'Editing');
  await ui.waitForSelector('#afterText[aria-invalid=true]');
  await ui.fill('#afterText', 'Details');
  await ui.fill('#minConfidence', '80');
  await valid();
  await ui.click('#raw');
  assert.equal(JSON.parse(await ui.inputValue('#workflow')).steps[0].visualEvidence.minConfidence, 80);
  await ui.click('#visual');
  await page.locator('section button').evaluate(node => { node.textContent = 'Continue'; });
  await ready();
  await ui.check('#approve');
  await ui.click('#start');
  try { await finished('SUCCEEDED'); }
  catch (error) {
    console.error('Last MV3 guards', await worker.evaluate(() => ({
      dispatch: globalThis.__v6DispatchGuard, capture: globalThis.__v6CaptureGuard
    })));
    throw error;
  }
  const trace = await ui.textContent('#trace');
  assert.match(trace, /LOCATED_BY_TEST_ID/);
  assert.match(trace, /OCR_BEFORE · match/);
  assert.match(trace, /OCR_AFTER · match/);
  assert.doesNotMatch(trace, /Editing|Details|data:image/);
  console.log('Scoped MV3 OCR and stable locator verified');
  assert.equal(await page.getAttribute('section', 'data-wf-stage'), 'PUBLISHED');
  assert.equal(await page.getAttribute('section', 'data-wf-intent'), await ui.inputValue('#intent'));
  await record('direct');
  await ui.click('#cancel');
  await ui.waitForSelector('#recording', { state: 'hidden' });
  assert.equal(await ui.isVisible('#suggestions'), false);
  await record('duplicate');
  await clickTo('REVIEW');
  await ui.click('#finish');
  await ui.click('#apply');
  await ui.waitForSelector('#names[aria-invalid=true]');
  await record('direct');
  await page.evaluate(() => {
    // A rerender and an unrelated marker on the SAME stage are insufficient.
    const root = document.querySelector('section');
    root.onclick = () => {
      const node = root.querySelector('button');
      node.replaceWith(node.cloneNode(true));
      root.querySelector('h2').dataset.wfMarker = 'toast';
    };
  });
  await clickTo('EDIT');
  await ui.click('#finish');
  await ui.click('#apply');
  await ui.waitForSelector('#after[aria-invalid=true]');
  assert.equal(await ui.inputValue('#marker'), '');
  assert.equal(await ui.isEnabled('#prepare'), false);
  await record('direct');
  await page.evaluate(() => { document.querySelector('section').dataset.wfEntity = 'draft-2'; });
  await ui.click('#finish');
  await ui.waitForSelector('#notice:not(:empty)');
  assert.equal(await ui.isVisible('#suggestions'), false);
  console.log('Draft, approval reset, ambiguous button, rerender and wrong entity guards passed');
  for (const mode of ['direct', 'indirect', 'duplicate', 'opaque']) {
    await page.goto(origin + '/' + mode);
    await ui.selectOption('#layout', mode === 'indirect' ? 'indirect' : 'direct');
    await ui.fill('#intent', mode);
    const input = recorded[mode] ?? JSON.parse(await ui.inputValue('#workflow'));
    if (mode === 'opaque') input.steps.at(-1).policy = { deadlineMs: 3000, maxAttempts: 1 };
    await ui.click('#raw');
    await ui.fill('#workflow', JSON.stringify(input));
    await ready();
    assert.equal(await ui.isEnabled('#start'), false);
    await ui.check('#approve');
    await ui.click('#start');
    const expected = mode === 'duplicate' ? 'NEEDS_REVIEW' : mode === 'opaque' ? 'Chờ đối soát' : 'SUCCEEDED';
    await finished(expected);
    if (mode === 'opaque') {
      const blocked = await post('/api/run', { profile, name: 'wait' }, session);
      assert.equal(blocked.status, 400);
      assert.match((await blocked.json()).error, /Engine v6/);
      await ui.reload();
      await ui.waitForSelector('#recovery[data-pending=true]');
      await valid(); // the initial sample is valid too
      const hold = Promise.withResolvers();
      await ui.route('**/api/v6/recover', async route => {
        await hold.promise;
        await route.continue();
      }, { times: 1 });
      try {
        await ui.click('#recover');
        assert.equal(await ui.getAttribute('#validation', 'data-ok'), 'false');
        assert.equal(await ui.isEnabled('#prepare'), false);
        assert.equal(await ui.isEnabled('#start'), false);
      } finally { hold.resolve(); }
      await ui.waitForFunction(intent => document.querySelector('#intent').value === intent &&
        document.querySelector('#stepId').value === 'published' && !document.querySelector('#fields').disabled, mode);
      await valid();
      assert.equal(await ui.inputValue('#intent'), mode);
      assert.equal(await ui.inputValue('#stepId'), 'published');
      assert.equal(await ui.isEnabled('#start'), false);
      assert.equal(await ui.isChecked('#approve'), false);
      assert.equal(JSON.parse(await ui.inputValue('#workflow')).steps.at(-1).policy.deadlineMs, 3000);
      assert.deepEqual(await page.evaluate(() => window.clicks), ['EDIT', 'REVIEW']);
      await page.evaluate(() => window.showReceipt());
      await ready();
      assert.equal(await ui.textContent('#start'), 'Chỉ đối soát');
      assert.equal(await ui.isVisible('#approval'), false);
      await ui.click('#start');
      await finished('SUCCEEDED');
      assert.match(await ui.textContent('#trace'), /RECONCILE_READ_ONLY/);
      await ui.waitForSelector('#recovery', { state: 'hidden' });
      console.log('Recovered the exact pending workflow after dashboard reload, no second publish');
    }
    const observed = await page.evaluate(() => ({ clicks: window.clicks, wrong: window.wrong }));
    const clicks = mode === 'duplicate' ? [] : mode === 'indirect' ? ['EDIT','DETAILS','REVIEW'] : ['EDIT','REVIEW'];
    assert.deepEqual(observed, { clicks, wrong: 0 });
    console.log('MV3 v6 fixture passed', mode, clicks.length, 'clicks');
  }
  await ui.click('#visual');
  await ui.setViewportSize({ width: 375, height: 800 });
  assert.ok(await ui.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const legacy = await post('/api/run', { profile, name: 'wait' }, session);
  assert.equal(legacy.status, 200, await legacy.text());
} catch (error) {
  console.error(logs.slice(-1800));
  const ui = context?.pages().find(page => page.url() === base + '/v6');
  if (ui) console.error(await ui.locator('#notice,#status,#trace,#connection').allTextContents().catch(() => []));
  throw error;
} finally {
  await context?.close();
  if (agent && agent.exitCode === null) {
    const closed = once(agent, 'close');
    agent.kill();
    await closed;
  }
  rmSync(temp, { recursive: true, force: true });
}
