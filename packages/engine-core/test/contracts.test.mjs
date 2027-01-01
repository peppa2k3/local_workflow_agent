import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorkflow } from '@local-workflow/engine-core/contracts';
import { binding, plan, publish, setup, step } from './fixture.mjs';

test('compiler resolves defaults and produces an immutable copy', () => {
  const source = step();
  delete source.policy;
  const result = compileWorkflow(plan(source));
  assert.equal(result.ok, true);
  const compiled = result.workflow.steps[0];
  assert.deepEqual(compiled.policy, { deadlineMs: 15000, maxAttempts: 2 });
  source.action.target.names[0] = 'other';
  assert.equal(compiled.action.target.names[0], 'Tiếp');
  assert.throws(() => { compiled.action.target.names[0] = 'other'; }, TypeError);
  assert.throws(() => result.workflow.steps.pop(), TypeError);
});

for (const [fault, mutate, path] of [
  ['v5 format', input => { input.schemaVersion = 5; }, 'schemaVersion'],
  ['missing proof on later step', input => { delete input.steps[1].postcondition; }, 'steps.1.postcondition'],
  ['duplicate IDs', input => { input.steps[1].stepId = 'review'; }, 'steps.1.stepId'],
  ['same stage', input => { input.steps[0].postcondition.stage = 'EDIT'; }, 'steps.0.postcondition.stage'],
  ['stage gap', input => { input.steps[1].precondition.stage = 'OTHER'; }, 'steps.1.precondition.stage'],
  ['unbounded retry', input => { input.steps[0].policy.maxAttempts = 500; }, 'steps.0.policy.maxAttempts'],
  ['unknown fallback', input => { input.steps[0].onError = 'continue'; }, 'steps.0'],
  ['downgraded publish', input => { input.steps[1].action.effect = 'reversible_navigation'; }, 'steps.1.action.effect'],
  ['non-unique selection', input => { input.steps[0].action.target.unique = false; }, 'steps.0.action.target.unique']
]) {
  test('rejects ' + fault + ' before any browser call', async t => {
    const input = plan(step(), publish());
    mutate(input);
    const { engine, calls } = setup(t);
    const result = await engine.run(input, binding);
    assert.equal(result.status, 'BLOCKED');
    assert.ok(result.issues.some(issue => issue.path === path));
    assert.deepEqual(calls.inspect, []);
  });
}

test('rejects an unbound entity and non-origin URLs', async t => {
  const { engine, calls } = setup(t);
  for (const patch of [{ entityKey: '' }, { origin: 'https://fixture.test/page' }, { origin: 'file://' }]) {
    const result = await engine.run(plan(step()), {
      ...binding, context: { ...binding.context, ...patch }
    });
    assert.equal(result.reason, 'invalid_run');
  }
  assert.equal(calls.inspect.length, 0);
});
