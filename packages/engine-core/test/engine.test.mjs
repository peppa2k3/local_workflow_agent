import { test } from 'node:test';
import assert from 'node:assert/strict';
import { after, before, binding, context, plan, publish, setup, step, target } from './fixture.mjs';

const approved = { approve: async () => true };
const short = action => ({ ...action, policy: { deadlineMs: 75 } });
const verdict = (req, kind) => ({ ...before(req), verdict: { attemptId: req.attemptId, kind } });

for (const indirect of [false, true]) {
  test('stage transition through ' + (indirect ? 'two identical Next targets' : 'one Next target'), async t => {
    let stage = 'EDIT';
    const { engine, calls, journal } = setup(t, {
      inspect(req) {
        return { ...target(req), snapshot: { ...before(req), stage } };
      },
      dispatch(req, token) {
        assert.equal(journal.latest(req.intentId, req.step.stepId).state, 'prepared');
        assert.equal(token, 'token-' + req.attemptId);
        stage = ({ EDIT: indirect ? 'DETAILS' : 'REVIEW', DETAILS: 'REVIEW', REVIEW: 'PUBLISHED' })[stage];
      },
      observe(req) { return { ...after(req), stage, markers: [stage + '-panel'] }; }
    }, approved);
    const first = indirect ? [step('EDIT', 'DETAILS'), step('DETAILS', 'REVIEW')] : [step()];
    const result = await engine.run(plan(...first, publish()), binding);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(stage, 'PUBLISHED');
    assert.deepEqual(calls.dispatch, indirect ? ['details', 'review', 'published'] : ['review', 'published']);
    assert.equal(result.trace.filter(e => e.phase === 'COMMITTED').length, calls.dispatch.length);
    assert.ok(!JSON.stringify(result).includes(context.entityKey));
  });
}

test('same stage with rerender or toast cannot unlock the next step', async t => {
  const { engine, calls } = setup(t, {
    observe: req => ({ ...before(req), markers: ['toast', 'REVIEW-panel'] })
  }, approved);
  const result = await engine.run(plan(short(step()), publish()), binding);
  assert.equal(result.status, 'UNKNOWN_OUTCOME');
  assert.deepEqual(calls.dispatch, ['review']);
});

test('delayed semantic marker is observed without dispatching again', async t => {
  let frames = 0;
  const { engine, calls } = setup(t, {
    observe(req) { return ++frames === 1 ? { ...after(req), markers: ['toast'] } : after(req); }
  });
  assert.equal((await engine.run(plan(step()), binding)).status, 'SUCCEEDED');
  assert.equal(frames, 2);
  assert.equal(calls.dispatch.length, 1);
});

for (const [reason, patch] of [
  ['ambiguous_target', { matches: 2 }],
  ['wrong_stage', { snapshot: { context, stage: 'OTHER', markers: [] } }],
  ['effect_mismatch', { effect: 'irreversible' }],
  ['invalid_observation', { actionable: 'yes' }]
]) {
  test('no action on ' + reason, async t => {
    const { engine, calls } = setup(t, { inspect: req => ({ ...target(req), ...patch }) });
    assert.equal((await engine.run(plan(step()), binding)).reason, reason);
    assert.equal(calls.dispatch.length, 0);
  });
}

for (const field of Object.keys(context)) {
  test('rejects changed ' + field + ' on either side of dispatch', async t => {
    const changed = { ...context, [field]: typeof context[field] === 'number' ? 99 :
      field === 'origin' ? 'https://other.test' : 'other' };
    for (const beforeAction of [true, false]) {
      const { engine, calls } = setup(t, beforeAction
        ? { inspect: req => ({ ...target(req), snapshot: { ...before(req), context: changed } }) }
        : { observe: req => ({ ...after(req), context: changed }) });
      const result = await engine.run(plan(step(), publish()), binding);
      assert.equal(result.reason, 'context_changed');
      assert.equal(calls.dispatch.length, beforeAction ? 0 : 1);
    }
  });
}

test('reacquires a missing target once and respects maxAttempts', async t => {
  for (const appears of [true, false]) {
    let count = 0;
    const { engine, calls } = setup(t, {
      inspect: req => ++count === 2 && appears ? target(req) : null
    });
    const result = await engine.run(plan(step()), binding);
    assert.equal(result.status, appears ? 'SUCCEEDED' : 'FAILED_BEFORE_DISPATCH');
    assert.equal(count, 2);
    assert.equal(calls.dispatch.length, appears ? 1 : 0);
  }
});

test('only an attempt-bound no-effect verdict permits a second navigation', async t => {
  let count = 0;
  const { engine, calls } = setup(t, {
    observe: req => ++count === 1 ? verdict(req, 'no_effect') : after(req)
  });
  assert.equal((await engine.run(plan(step()), binding)).status, 'SUCCEEDED');
  assert.equal(calls.dispatch.length, 2);
  const stale = setup(t, {
    observe: req => verdict({ ...req, attemptId: 'wrong' }, 'no_effect')
  });
  assert.equal((await stale.engine.run(plan(short(step())), binding)).status, 'UNKNOWN_OUTCOME');
  assert.equal(stale.calls.dispatch.length, 1);
});

test('publish requires explicit approval from the host', async t => {
  for (const options of [{}, { approve: async () => false }]) {
    const { engine, calls } = setup(t, {}, options);
    assert.equal((await engine.run(plan(publish()), binding)).reason, 'approval_required');
    assert.equal(calls.dispatch.length, 0);
  }
});

test('an irreversible action is never repeated even with explicit negative proof', async t => {
  for (const kind of ['no_effect', 'rejected']) {
    const { engine, calls } = setup(t, { observe: req => verdict(req, kind) }, approved);
    for (let call = 0; call < 2; call++) {
      assert.equal((await engine.run(plan(publish()), binding)).status, 'FAILED_VERIFIED');
    }
    assert.equal(calls.dispatch.length, 1);
  }
});

test('publish needs a new matching receipt, not just a success screen', async t => {
  for (const patch of [null, { intentId: 'wrong' }, { stepId: 'wrong' }, { entityKey: 'wrong' }, {}]) {
    const { engine, calls } = setup(t, {
      inspect: req => ({ ...target(req), snapshot: { ...before(req),
        receipt: { ...after(req).receipt, id: patch && !Object.keys(patch).length ? 'receipt-1' : 'old', intentId: 'other' }
      } }),
      observe(req) {
        const snapshot = after(req);
        if (patch) Object.assign(snapshot.receipt, patch);
        else delete snapshot.receipt;
        return snapshot;
      }
    }, approved);
    assert.equal((await engine.run(plan(short(publish())), binding)).status, 'UNKNOWN_OUTCOME');
    assert.equal(calls.dispatch.length, 1);
  }
});

test('existing matching receipt prevents another publish', async t => {
  const { engine, calls } = setup(t, {
    inspect: req => ({ ...target(req), snapshot: { ...before(req), receipt: after(req).receipt } })
  }, approved);
  assert.equal((await engine.run(plan(publish()), binding)).reason, 'receipt_already_present');
  assert.equal(calls.dispatch.length, 0);
});

test('lost dispatch ACK and observation failure both trigger read-only recovery', async t => {
  for (const lost of ['dispatch', 'observe']) {
    const { engine, calls } = setup(t, {
      dispatch() { if (lost === 'dispatch') throw Error('lost ACK'); },
      observe(req, phase) {
        if (phase === 'after') throw Error('disconnected');
        return after(req);
      }
    }, approved);
    assert.equal((await engine.run(plan(publish()), binding)).status, 'SUCCEEDED');
    assert.equal(calls.dispatch.length, 1);
    assert.equal(calls.observe.at(-1), 'reconcile');
  }
});

test('deadline bounds a hung adapter before and after dispatch', async t => {
  for (const phase of ['inspect', 'dispatch', 'observe']) {
    const { engine, calls } = setup(t, { [phase]: () => new Promise(() => {}) });
    const result = await engine.run(plan(short(step())), binding);
    assert.equal(result.reason, 'deadline');
    assert.equal(result.status, phase === 'inspect' ? 'FAILED_BEFORE_DISPATCH' : 'UNKNOWN_OUTCOME');
    assert.equal(calls.dispatch.length, phase === 'inspect' ? 0 : 1);
  }
});

test('stop is confirmed only before dispatch', async t => {
  for (const phase of ['inspect', 'dispatch']) {
    const controller = new AbortController();
    const { engine, calls } = setup(t, { [phase]: () => controller.abort() });
    const result = await engine.run(plan(step(), publish()), binding, controller.signal);
    assert.equal(result.status, phase === 'inspect' ? 'CANCELLED_CONFIRMED' : 'UNKNOWN_OUTCOME');
    assert.equal(calls.dispatch.length, phase === 'inspect' ? 0 : 1);
  }
});

test('target replaced before input cannot pass via an unrelated matching screen', async t => {
  const { engine, calls, journal } = setup(t, { dispatch: () => 'not_sent' });
  const result = await engine.run(plan(step(), publish()), binding);
  assert.equal(result.status, 'FAILED_BEFORE_DISPATCH');
  assert.equal(result.reason, 'target_changed');
  assert.deepEqual(calls.observe, []);
  assert.equal(journal.latest(binding.intentId, 'review').state, 'no_effect');
});
