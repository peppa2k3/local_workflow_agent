const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { fixture } = require('./helpers/remote');
const { createCommandApi } = require('../control-server/src/commands');
const { createRemoteClient } = require('../local-workflow-agent/src/integrations/remote/remote-client');
const { createScenarioStore } = require('../local-workflow-agent/src/workflow/scenario-store');

(async () => {
  const f = await fixture(createCommandApi), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-pool-'));
  const api = f.browser(), other = f.browser(), runs = new Map();
  let starts = 0, stops = 0, received;
  const workflows = {
    status: () => ({ running: false, extensionConnected: true }),
    start(profile, scenario, upload, name, variables, timeout, id) {
      starts++; received = { profile, scenario, name, variables };
      const run = { runId: id, state: 'running', index: 0, total: scenario.steps.length, steps: [] };
      runs.set(id, run); return run;
    },
    getRun: id => runs.get(id),
    stopRun(id) { stops++; const run = runs.get(id); if (run) run.state = 'cancelled'; return run; }
  };
  fs.mkdirSync(path.join(dir, 'scenarios'));
  const scenarios = createScenarioStore(path.join(dir, 'scenarios'));
  const client = createRemoteClient({ dataDir: dir, scenarios, workflows, profiles: () => [{ directory: 'Default', name: 'Test' }], allowHttp: true });
  const policy = { profiles: ['Default'], scenarios: [], variables: {}, allowScenarioPool: true };
  try {
    await api('/api/scenarios-pool', undefined, 401);
    await api('/api/login', { email: 'alice@example.test', password: 'long-password-alice' });
    await other('/api/login', { email: 'bob@example.test', password: 'long-password-bob' });
    const doc = { profile: 'Profile 99', variables: { caption: 'Shared' }, steps: [{ action: 'wait', ms: 10 }] };
    await api('/api/scenarios-pool', { action: 'save', name: 'bad', document: {} }, 400);
    await api('/api/scenarios-pool', { action: 'save', name: 'big', document: { ...doc, name: 'a'.repeat(48000) } }, 413);
    await api('/api/scenarios-pool', { action: 'save', name: 'csrf', document: doc }, 403, { headers: { 'x-csrf-token': '' } });
    const item = (await api('/api/scenarios-pool', { action: 'save', name: 'Common scenario', document: doc })).scenario;
    assert.equal(item.revision, 1);
    assert.equal((await other('/api/scenarios-pool')).scenarios.length, 0);
    await other('/api/scenarios-pool', { action: 'delete', id: item.id, revision: 1 }, 404);
    await api('/api/scenarios-pool', { action: 'save', id: item.id, revision: 0, name: 'old', document: doc }, 409);

    await client.action('policy', { ...policy, allowScenarioPool: false });
    await client.action('pair-start', { url: f.origin, name: 'Pool local' });
    await api('/api/pair-claim', { code: client.status().pending.code }); await client.tick();
    await client.action('pair-approve', { claim: client.status().pending.claim }); await client.tick();
    const deviceId = client.status().device.id;
    const payload = { deviceId, requestId: randomUUID(), type: 'run', scenario: 'pool-' + item.id,
      profile: 'Default', poolId: item.id, poolRevision: 1, variables: { caption: 'Override' } };
    await api('/api/commands', payload, 403);
    await client.action('policy', policy); await client.tick();
    assert.equal((await api('/api/devices')).devices[0].metadata.allowScenarioPool, true);
    await other('/api/commands', payload, 404);
    await api('/api/commands', { ...payload, profile: 'Profile 2' }, 403);
    await api('/api/commands', { ...payload, variables: { unknown: true } }, 403);
    await api('/api/commands', payload);
    // Editing/deleting the pool cannot change a queued command or break its retry.
    await api('/api/scenarios-pool', { action: 'save', id: item.id, revision: 1, name: 'v2', document: { ...doc, steps: [{ action: 'wait', ms: 20 }] } });
    await api('/api/commands', { ...payload, requestId: randomUUID() }, 409);
    assert.equal((await api('/api/commands', payload)).duplicate, true);
    await api('/api/scenarios-pool', { action: 'delete', id: item.id, revision: 2 });
    assert.equal((await api('/api/commands', payload)).duplicate, true);
    await client.tick(); await client.tick();
    assert.equal(starts, 1);
    assert.equal(received.scenario.steps[0].ms, 10);
    assert.equal(received.scenario.profile, 'Default');
    assert.equal(received.variables.caption, 'Override');
    assert.deepEqual(scenarios.list(), []);
    assert.equal(stops, 0);
    assert.equal((await api('/api/commands?device=' + deviceId)).commands[0].state, 'running');
    const promptId = randomUUID();
    let decision;
    workflows.status = () => ({ running: true, remote: true, extensionConnected: true, executionId: payload.requestId,
      scenario: payload.scenario, confirmation: { id: promptId, kind: 'stepError', step: 1, message: 'Retry pool step?', expiresAt: Date.now() + 30000 } });
    workflows.resolveConfirmation = (...args) => { decision = args; };
    await client.tick();
    const prompt = (await api('/api/commands?device=' + deviceId)).prompts[0];
    assert.equal(prompt.id, promptId);
    await api('/api/confirmation', { deviceId, id: promptId, runId: payload.requestId, proceed: 'retry' });
    await client.tick();
    assert.equal(decision[3], 'retry');
    workflows.status = () => ({ running: false, extensionConnected: true });
    await client.action('policy', { ...policy, allowScenarioPool: false });
    assert.equal(stops, 1);

    // A newer server cannot bypass a local permission, and redelivery never replays.
    const { createRemoteExecutor } = require('../local-workflow-agent/src/integrations/remote/remote-executor');
    const executor = createRemoteExecutor({ dataDir: dir, scenarios, workflows, getPolicy: () => ({ ...policy, allowScenarioPool: false }) });
    const rejected = { id: randomUUID(), type: 'run', expires: Date.now() + 10000, payload: {
      ...payload, pool: { id: item.id, revision: 1, document: doc } } };
    await executor.execute(rejected, deviceId); await executor.execute(rejected, deviceId);
    assert.equal(executor.reports(deviceId).find(r => r.id === rejected.id).result.state, 'rejected');
    assert.equal(starts, 1);
    const enabled = createRemoteExecutor({ dataDir: dir, scenarios, workflows, getPolicy: () => policy });
    const invalid = { ...rejected, id: randomUUID(), payload: { ...rejected.payload, pool: { id: item.id, revision: 1, document: { steps: [{ action: 'not-an-action' }] } } } };
    await enabled.execute(invalid, deviceId);
    assert.equal(enabled.reports(deviceId).find(r => r.id === invalid.id).result.state, 'rejected');
    assert.equal(starts, 1);
    // Exercise the real workflow engine as well as the polling adapter.
    const { createWorkflows } = require('../local-workflow-agent/src/workflow/workflows');
    const engine = createWorkflows({ scenarios, profiles: () => [{ directory: 'Default' }], defaultProfile: 'Default' });
    const real = createRemoteExecutor({ dataDir: dir, scenarios, workflows: engine, getPolicy: () => policy });
    const wait = { ...rejected, id: randomUUID() };
    await real.execute(wait, deviceId);
    for (let i = 0; i < 100 && engine.getRun(wait.id)?.state === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(engine.getRun(wait.id).state, 'succeeded');
    await real.execute(wait, deviceId);
    assert.equal(real.reports(deviceId).find(r => r.id === wait.id).result.state, 'succeeded');
    console.log('scenarios pool: auth, isolation, revisions, snapshots, polling, policy and validation passed');
  } finally {
    client.close(); await f.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
