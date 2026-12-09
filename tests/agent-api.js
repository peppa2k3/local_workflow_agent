const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-agent-test-'));
  let child;
  try {
    const probe = http.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    fs.writeFileSync(path.join(temp, 'Local State'), JSON.stringify({ profile: { info_cache: {
      'Profile 1': { name: 'First test profile' }, 'Profile 2': { name: 'Second test profile' }, '../invalid': { name: 'Ignore' }
    } } }));
    child = spawn(process.execPath, ['local-agent.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, LOCAL_AGENT_ENV_FILE: path.join(temp, '.env'), MONGODB_URI: '', LOCAL_AGENT_DATA_DIR: path.join(temp, 'activity'), LOCAL_AGENT_PORT: String(port), CHROME_PROFILE: 'Profile 1', CHROME_USER_DATA_DIR: temp, LOCAL_AGENT_SCENARIOS_DIR: temp },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; });
    child.stderr.on('data', chunk => { log += chunk; });
    const base = `http://127.0.0.1:${port}`;
    async function api(route, body, method = body ? 'POST' : 'GET', expected = 200) {
      const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const data = await response.json();
      assert.equal(response.status, expected, JSON.stringify(data));
      return data;
    }
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { await fetch(base + '/api/profiles'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert(ready, log);
    const profiles = await api('/api/profiles');
    assert.deepEqual(profiles.profiles.map(item => item.directory), ['Profile 1', 'Profile 2']);
    assert.equal(profiles.profiles[0].name, 'First test profile');
    assert.equal(typeof profiles.performance.memoryMb, 'number');
    assert(profiles.capabilities.includes('variables-v1'));
    const contentPage = await fetch(base + '/content');
    assert.equal(contentPage.status, 200); assert.match(await contentPage.text(), /Kho nội dung/);
    await api('/api/remote/status', undefined, 'GET', 403);
    const remotePage = await fetch(base + '/remote'); assert.equal(remotePage.status, 200);
    const remoteHtml = await remotePage.text(), localSession = remoteHtml.match(/name="local-agent-session" content="([a-f0-9]{64})"/)[1];
    await api('/api/scanner/status', undefined, 'GET', 403);
    const scannerToken = { 'x-local-agent-session': localSession, 'Content-Type': 'application/json' };
    const scannerPage = await fetch(base + '/scanner');
    assert.match(await scannerPage.text(), /scanner.js/);
    for (const enabled of [true, false]) {
      const toggle = await fetch(base + '/api/scanner/toggle', { method: 'POST', headers: scannerToken, body: JSON.stringify({ enabled }) });
      assert.equal(toggle.status, 200);
      const scannerState = await (await fetch(base + '/api/scanner/status', { headers: scannerToken })).json();
      assert.equal(scannerState.enabled, enabled);
      assert.equal(scannerState.topics[0].code, 'gia-dinh');
    }
    assert.deepEqual(await (await fetch(base + '/api/scanner/export', { headers: scannerToken })).json(), []);
    const remoteResponse = await fetch(base + '/api/remote/status', { headers: { 'x-local-agent-session': localSession } });
    assert.equal(remoteResponse.status, 200); assert.equal((await remoteResponse.json()).configured, false);
    assert.equal((await fetch(base + '/api/remote/status', { headers: { origin: 'chrome-extension://abcd', 'x-local-agent-session': localSession } })).status, 403);
    assert.equal((await fetch(base + '/remote.js')).status, 200);
    assert.equal((await api('/api/content/status')).enabled, false);
    await api('/api/content/catalog/pages', undefined, 'GET', 503);
    const clients = [{ profile: 'Profile 1', clientId: 'first' }, { profile: 'Profile 2', clientId: 'second' }];
    await api('/state', { clientId: 'legacy' }, 'POST', 400);
    for (const client of clients) await api('/state', client);
    await api('/state', { profile: 'Profile 1', clientId: 'duplicate' }, 'POST', 400);
    await api('/api/scenarios/test', { name: 'test', steps: [
      { action: 'openUrl', url: 'https://example.test/' }, { action: 'click', selector: '#next' }
    ] }, 'PUT');
    await api('/api/scenarios/test/clone', { name: 'test-copy' });
    assert.deepEqual((await api('/api/scenarios/test-copy')).steps, (await api('/api/scenarios/test')).steps);
    await api('/api/scenarios/test/clone', { name: 'test-copy' }, 'POST', 400);
    await api('/api/scenarios/test/clone', { name: '../escape' }, 'POST', 400);
    for (const client of clients) await api('/api/run', { name: 'test', profile: client.profile });
    await api('/api/scenarios/test', undefined, 'DELETE', 400);
    await api('/api/scenarios/test-copy', undefined, 'DELETE');
    assert(!(await api('/api/scenarios')).names.includes('test-copy'));
    await api('/api/scenarios/test-copy', undefined, 'DELETE', 400);
    await api('/api/scenarios/%2e%2e%2fescape', undefined, 'DELETE', 400);
    const first = await api('/next', clients[0]);
    const second = await api('/next', clients[1]);
    assert.equal(first.step.action, 'openUrl'); assert.equal(second.step.action, 'openUrl');
    assert.equal((await api('/next', clients[0])).step, null);
    await api('/result', { ...clients[0], runId: first.runId, id: first.step.id, ok: true, tabId: 11 });
    const next = await api('/next', clients[0]);
    assert.equal(next.step.action, 'click'); assert.equal(next.tabId, 11);
    await api('/api/stop', { profile: 'Profile 1' });
    const history = await api('/api/history?profile=Profile%201');
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].state, 'cancelled');
    assert.deepEqual(history.runs[0].steps.map(step => step.state), ['succeeded', 'cancelled']);
    assert.equal((await api('/api/history/' + first.runId)).stoppedAtStep, 2);
    assert.equal((await api('/api/status?profile=Profile%201')).running, false);
    assert.equal((await api('/api/status?profile=Profile%202')).running, true);
    const replay = await api('/api/history/rerun', { runId: first.runId });
    assert.notEqual(replay.runId, first.runId);
    assert.equal(replay.profile, clients[0].profile);
    assert.equal((await api('/next', clients[0])).step.action, 'openUrl');
    await api('/api/stop', { profile: clients[0].profile });
    await api('/api/profiles/open', { profile: '../invalid' }, 'POST', 400);
    await api('/api/scenarios/typing', { variables: { tenphimn: 'Tên phim tiếng Việt lần một' }, steps: [{ action: 'type', selector: '#editor', text: '{{tenphimn}}' }] }, 'PUT');
    await api('/api/run', { name: 'typing', profile: 'Profile 1' });
    const typing = await api('/next', clients[0]);
    assert.equal(typing.step.text, 'Tên phim tiếng Việt lần một', 'HTTP dispatch must expand the variable rather than send its token');
    assert.equal((await api('/api/scenarios/typing')).steps[0].text, '{{tenphimn}}', 'running does not hard-code the saved template');
    await api('/api/stop', { profile: 'Profile 1' });
    const updated = await api('/api/scenarios/typing'); updated.variables.tenphimn = 'Tên phim mới cho lần hai';
    await api('/api/scenarios/typing', updated, 'PUT');
    await api('/api/run', { name: 'typing', profile: 'Profile 1' });
    assert.equal((await api('/next', clients[0])).step.text, 'Tên phim mới cho lần hai', 'next run reads the latest variable value');
    await api('/api/stop', { profile: 'Profile 1' });
    await api('/api/history/rerun', { runId: typing.runId });
    assert.equal((await api('/next', clients[0])).step.text, 'Tên phim tiếng Việt lần một');
    await api('/api/stop', { profile: 'Profile 1' });
    delete updated.variables.tenphimn;
    await api('/api/scenarios/typing', updated, 'PUT');
    await api('/api/run', { name: 'typing', profile: 'Profile 1' }, 'POST', 400);
    await api('/api/scenarios/typing', undefined, 'DELETE');
    assert(!(await api('/api/scenarios')).names.includes('typing'));
    await api('/api/stop', { profile: 'Profile 2' });
    const pinned = { profile: 'Profile 2', steps: [{ action: 'openUrl', url: 'https://example.test/' }] };
    await api('/api/scenarios/pinned', { ...pinned, profile: '../invalid' }, 'PUT', 400);
    await api('/api/scenarios/pinned', pinned, 'PUT');
    assert.equal((await api('/api/run', { name: 'pinned', profile: 'Profile 1' })).profile, 'Profile 2');
    assert.equal((await api('/next', clients[1])).step.action, 'openUrl');
    const scheduled = await fetch(base + '/api/schedules', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-local-agent-session': localSession },
      body: JSON.stringify({ scenario: 'pinned', profile: 'Profile 1', scheduledAt: Date.now() + 60000 })
    });
    assert.equal(scheduled.status, 201);
    const scheduledTask = await scheduled.json();
    assert.equal(scheduledTask.profile, 'Profile 2');
    await api('/api/scenarios/pinned/rename', { name: 'renamed' }, 'POST', 400);
    await api('/api/stop', { profile: 'Profile 2' });
    await api('/api/scenarios/pinned/rename', { name: 'test' }, 'POST', 409);
    await api('/api/scenarios/pinned/rename', { name: '../escape' }, 'POST', 400);
    const beforeRename = fs.readFileSync(path.join(temp, 'pinned.json'), 'utf8');
    assert.equal((await api('/api/scenarios/pinned/rename', { name: 'renamed' })).name, 'renamed');
    assert.equal(fs.readFileSync(path.join(temp, 'renamed.json'), 'utf8'), beforeRename);
    assert(!fs.existsSync(path.join(temp, 'pinned.json')));
    const scheduleState = await fetch(base + '/api/profiles', { headers: { 'x-local-agent-session': localSession } });
    assert.equal((await scheduleState.json()).schedules.find(task => task.id === scheduledTask.id).scenario, 'renamed');
    assert.equal((await api('/api/run', { name: 'renamed', profile: 'Profile 1' })).profile, 'Profile 2');
    await api('/api/scenarios/missing-profile', { ...pinned, profile: 'Profile 99' }, 'PUT');
    await api('/api/run', { name: 'missing-profile', profile: 'Profile 1' }, 'POST', 400);
    console.log('Agent HTTP profile discovery, registration, dispatch and scoped stop: OK');
  } finally {
    if (child && child.exitCode === null) {
      const closed = new Promise(resolve => child.once('close', resolve));
      child.stdin.end('exit\n');
      const timer = setTimeout(() => child.kill(), 3000);
      await closed; clearTimeout(timer);
    }
    if (path.dirname(path.resolve(temp)) !== path.resolve(os.tmpdir())) throw new Error('Unexpected test fixture directory');
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
