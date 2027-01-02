import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { compileWorkflow } from '@local-workflow/engine-core';
import { spawnSync } from 'node:child_process';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';
import { binding, context, plan, publish, setup, step } from './fixture.mjs';

function store(t) {
  const dir = mkdtempSync(join(tmpdir(), 'engine-core-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'journal.sqlite');
}

for (const phase of ['prepared', 'dispatched', 'committed']) {
  test('process death after ' + phase + ' never repeats the operation', async t => {
    const path = store(t);
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { SqliteJournal } from '@local-workflow/engine-core/sqlite';
      import { binding, plan, publish, setup } from ${JSON.stringify(new URL('./fixture.mjs', import.meta.url).href)};
      const journal = new SqliteJournal(process.argv[1]);
      const phase = process.argv[2];
      const original = journal.prepare.bind(journal);
      journal.prepare = (...args) => {
        const saved = original(...args);
        if (saved && phase === 'prepared') process.exit(42);
        return saved;
      };
      const { engine } = setup(null, {
        dispatch() { if (phase === 'dispatched') process.exit(42); }
      }, { journal, approve: async () => true });
      const result = await engine.run(plan(publish()), binding);
      if (phase === 'committed' && result.status === 'SUCCEEDED') process.exit(42);
    `, path, phase], { cwd: new URL('..', import.meta.url), timeout: 5000, encoding: 'utf8' });
    assert.equal(child.status, 42, child.stderr);
    const journal = new SqliteJournal(path);
    try {
      const { calls, engine } = setup(t, phase === 'prepared'
        ? { observe() { throw Error('no proof yet'); } } : {}, { journal });
      const result = await engine.run(plan(publish()), binding);
      assert.equal(result.status, phase === 'prepared' ? 'UNKNOWN_OUTCOME' : 'SUCCEEDED');
      assert.deepEqual(calls.inspect, []);
      assert.deepEqual(calls.dispatch, []);
      assert.deepEqual(calls.observe, phase === 'committed' ? [] : ['reconcile']);
    } finally {
      journal.close();
    }
    const data = readFileSync(path);
    for (const privateValue of [context.profile, context.entityKey, context.origin, 'receipt-1']) {
      assert.equal(data.includes(privateValue), false);
    }
  });
}

test('retrying a workflow reuses committed steps and only reads the pending one', async t => {
  const { engine, journal, calls } = setup(t, {
    observe(req) {
      if (req.step.action.type === 'publish') throw Error('lost receipt');
      return { context, stage: 'REVIEW', markers: ['REVIEW-panel'] };
    }
  }, { approve: async () => true });
  const input = plan(step(), publish());
  assert.equal((await engine.run(input, binding)).status, 'UNKNOWN_OUTCOME');
  assert.deepEqual(calls.dispatch, ['review', 'published']);
  const restored = setup(t, {}, { journal });
  assert.equal((await restored.engine.run(input, binding)).status, 'SUCCEEDED');
  assert.deepEqual(restored.calls, { inspect: [], dispatch: [], observe: ['reconcile'] });
  const replayed = await restored.engine.run(input, binding);
  assert.deepEqual(replayed.trace.map(e => e.phase), ['REPLAYED', 'REPLAYED']);
});

test('intent IDs cannot be rebound to another workflow, profile or draft', async t => {
  const { engine, calls } = setup(t);
  await engine.run(plan(step()), binding);
  for (const patch of [{ profile: 'other' }, { entityKey: 'draft-2' }]) {
    const result = await engine.run(plan(step()), { ...binding, context: { ...context, ...patch } });
    assert.equal(result.reason, 'intent_conflict');
  }
  assert.equal((await engine.run(plan(publish()), binding)).reason, 'intent_conflict');
  assert.deepEqual(calls.inspect, ['review']);
});

test('overlapping runs lock only their profile, including on another connection', async t => {
  const path = store(t);
  const a = new SqliteJournal(path);
  const b = new SqliteJournal(path);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const one = setup(t, { async dispatch() { entered.resolve(); await release.promise; } }, { journal: a });
  const two = setup(t, {}, { journal: b });
  const other = { ...binding, intentId: 'job-2' };
  const first = one.engine.run(plan(step()), binding);
  try {
    await entered.promise;
    assert.equal((await one.engine.run(plan(step()), other)).reason, 'profile_busy');
    assert.equal((await two.engine.run(plan(step()), other)).reason, 'profile_busy');
    assert.equal(two.calls.dispatch.length, 0);
    const different = { intentId: 'job-3', context: { ...context, profile: 'profile-2' } };
    assert.equal((await two.engine.run(plan(step()), different)).status, 'SUCCEEDED');
    release.resolve();
    assert.equal((await first).status, 'SUCCEEDED');
    assert.equal((await two.engine.run(plan(step()), other)).status, 'SUCCEEDED');
  } finally {
    release.resolve();
    await first;
    a.close();
    b.close();
  }
});

test('unknown outcome blocks a new intent until read-only reconciliation succeeds', async t => {
  const one = setup(t, { observe() { throw Error('offline'); } });
  const two = setup(t, {}, { journal: one.journal });
  const other = { ...binding, intentId: 'job-2' };
  assert.equal((await one.engine.run(plan(step()), binding)).status, 'UNKNOWN_OUTCOME');
  assert.equal((await two.engine.run(plan(step()), other)).reason, 'profile_busy');
  assert.equal((await two.engine.run(plan(step()), binding)).status, 'SUCCEEDED');
  assert.deepEqual(two.calls.dispatch, []);
  assert.equal((await two.engine.run(plan(step()), other)).status, 'SUCCEEDED');
});

test('journal failures stop before dispatch or before advancing to the next step', async t => {
  for (const method of ['prepare', 'finish']) {
    const { engine, journal, calls } = setup(t, {}, { approve: async () => true });
    journal[method] = () => { throw Error('write failed'); };
    const result = await engine.run(plan(step(), publish()), binding);
    assert.equal(result.reason, 'journal_error');
    assert.equal(result.status, method === 'prepare' ? 'BLOCKED' : 'UNKNOWN_OUTCOME');
    assert.deepEqual(calls.dispatch, method === 'prepare' ? [] : ['review']);
  }
});

test('reconcile mode reads an unresolved step but cannot execute the following step', async t => {
  const first = setup(t, { observe() { throw Error('offline'); } });
  const input = plan(step(), publish());
  await first.engine.run(input, binding);
  assert.equal(first.journal.pending(context.profile).stepId, 'review');
  const restored = setup(t, {}, { journal: first.journal, approve: async () => true });
  const result = await restored.engine.run(input, binding, undefined, 'reconcile');
  assert.equal(result.reason, 'resume_required');
  assert.equal(first.journal.pending(context.profile), null);
  assert.deepEqual(restored.calls, { inspect: [], dispatch: [], observe: ['reconcile'] });
});

test('failed checkpoint write rolls back the replay fence and prevents dispatch', async t => {
  const path = store(t);
  const db = new SqliteJournal(path);
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); db.close(); });
  raw.exec("CREATE TRIGGER fail_save BEFORE INSERT ON v6_recovery BEGIN SELECT RAISE(ABORT, 'disk error'); END;");
  const input = compileWorkflow(plan(step())).workflow;
  const journal = db.withRecovery(binding, input);
  const { engine, calls } = setup(t, {}, { journal });
  assert.equal((await engine.run(input, binding)).reason, 'journal_error');
  assert.deepEqual(calls.dispatch, []);
  assert.equal(db.pending(context.profile), null);
  assert.equal(db.recovery(context.profile), null);
  raw.exec('DROP TRIGGER fail_save');
  assert.equal((await engine.run(input, binding)).status, 'SUCCEEDED');
  assert.equal(db.recovery(context.profile), null);
});

test('stored recovery excludes context and approval, rejects disallowed origins and corrupted JSON', async t => {
  const path = store(t);
  const db = new SqliteJournal(path);
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); db.close(); });
  const input = compileWorkflow(plan(step())).workflow;
  const journal = db.withRecovery(binding, input);
  const { engine } = setup(t, { observe() { throw Error('lost'); } }, { journal });
  await engine.run(input, binding);
  const { attemptId } = db.recovery(context.profile);
  const json = JSON.stringify(raw.prepare('SELECT * FROM v6_recovery').get());
  for (const privateValue of [context.origin, context.documentId, context.entityKey, context.profile, 'approvePublish', 'ticket']) {
    assert.equal(json.includes(privateValue), false);
  }
  assert.equal(db.recoverPlan(context.profile, attemptId, ['https://unrelated.test']), null);
  assert.deepEqual(db.recoverPlan(context.profile, attemptId, [context.origin]).workflow, input);
  raw.prepare('UPDATE v6_recovery SET plan = ?').run('{"schemaVersion":6,"steps":[]}');
  assert.equal(db.recoverPlan(context.profile, attemptId, [context.origin]), null);
  assert.equal(db.pending(context.profile).stepId, 'review');
});
