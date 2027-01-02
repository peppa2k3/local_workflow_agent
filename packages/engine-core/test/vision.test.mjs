import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorkflow } from '@local-workflow/engine-core';
import { compareLine, visualBlock } from '../dist/vision.js';
import { after, before, binding, context, plan, publish, setup, step, target } from './fixture.mjs';

const rule = { mode: 'required', roi: 'panel', before: 'Editing', after: 'Review' };
const word = (name, score, row = 1) => ['5', 1, 1, 1, row, 1, 0, 0, 80, 25, score, name].join('\t');

test('OCR uses exact Unicode text, one line, and the weakest word, never a substring or average', () => {
  const tsv = [word('XẾP', 99), word('hàng', 84.9)].join('\n');
  assert.deepEqual(compareLine(tsv, 'Xếp hàng', 85), { status: 'visual_uncertain', confidence: 84 });
  assert.equal(compareLine(tsv, 'Xếp  hàng', 84).status, 'match');
  assert.equal(compareLine(tsv, 'Xếp', 84).status, 'visual_conflict');
  assert.equal(compareLine(tsv, 'Xep hang', 84).status, 'visual_conflict');
  for (const invalid of ['', word('A', 101), word('A', 'NaN'), word('A', 90) + '\n' + word('B', 90, 2)]) {
    assert.equal(compareLine(invalid, 'A', 80).status, 'visual_uncertain');
  }
  for (const mode of ['required', 'optional']) {
    assert.equal(visualBlock({ ...rule, mode }, { status: 'visual_conflict' }), 'visual_conflict');
    assert.equal(visualBlock({ ...rule, mode }, { status: 'visual_uncertain' }), mode === 'required' ? 'visual_uncertain' : null);
  }
});

test('compiler rejects unsafe ROI selectors, unsupported OCR settings and unchanged labels', () => {
  for (const patch of [{ roi: '*' }, { language: '-l' }, { minConfidence: 69 },
    { mode: 'bypass' }, { after: 'EDITING' }, { before: 'A\nB' }, { saveImage: true }]) {
    assert.equal(compileWorkflow(plan({ ...step(), visualEvidence: { ...rule, ...patch } })).ok, false);
  }
  assert.equal(compileWorkflow(plan({ ...step(), visualEvidence: rule })).ok, true);
});

test('missing screenshot capability is explicit, with no click under a required rule', async t => {
  for (const mode of ['required', 'optional']) {
    const { engine, calls } = setup(t);
    const result = await engine.run(plan({ ...step(), visualEvidence: { ...rule, mode } }), binding);
    assert.equal(result.reason, mode === 'required' ? 'visual_unavailable' : 'verified');
    assert.equal(calls.dispatch.length, mode === 'required' ? 0 : 1);
    assert.equal(result.trace.find(e => e.phase === 'OCR_BEFORE').visual.status, 'visual_unavailable');
  }
});

test('old markers, missing previous marker and duplicate post markers cannot pass', async t => {
  const old = setup(t, { inspect: req => ({ ...target(req), snapshot: { ...before(req), markers: ['REVIEW-panel'] } }) });
  assert.equal((await old.engine.run(plan(step()), binding)).reason, 'marker_already_present');
  assert.equal(old.calls.dispatch.length, 0);
  const lost = setup(t, { inspect: req => ({ ...target(req), snapshot: { ...before(req), markers: [] } }) },
    { approve: async () => true });
  assert.equal((await lost.engine.run(plan(step(), publish()), binding)).reason, 'previous_marker_lost');
  assert.deepEqual(lost.calls.dispatch, ['review']);
  const duplicate = setup(t, { observe: req => ({ ...after(req), markers: ['REVIEW-panel','REVIEW-panel'] }) });
  assert.equal((await duplicate.engine.run(plan({ ...step(), policy: { deadlineMs: 100 } }), binding)).status, 'UNKNOWN_OUTCOME');
  assert.equal(duplicate.calls.dispatch.length, 1);
});

test('read-only waits do not consume attempts, and a popup after dispatch keeps the durable fence', async t => {
  let busy = true, popup = true;
  const { engine, journal, calls } = setup(t, {
    inspect(req) {
      const data = target(req);
      if (busy) data.snapshot.obstruction = 'loading';
      busy = false;
      return data;
    },
    observe: req => popup ? { ...after(req), obstruction: 'popup' } : after(req)
  });
  const input = plan({ ...step(), policy: { maxAttempts: 1, deadlineMs: 1000 } });
  const first = await engine.run(input, binding);
  assert.equal(first.reason, 'popup');
  assert.equal(first.trace.filter(e => e.phase === 'WAIT_LOADING').length, 1);
  assert.equal(journal.pending(context.profile).stepId, 'review');
  popup = false;
  assert.equal((await engine.run(input, binding, undefined, 'reconcile')).status, 'SUCCEEDED');
  assert.deepEqual(calls.dispatch, ['review']);
});

test('visual recheck never commits a changed draft or a swapped receipt', async t => {
  for (const swap of ['receipt', 'draft']) {
    let reads = 0;
    const { engine, journal, calls } = setup(t, { observe(req) {
      const data = after(req);
      if (++reads === 2) {
        if (swap === 'draft') data.context = { ...context, entityKey: 'other' };
        else data.receipt.id = 'replaced';
      }
      return data;
    } }, { approve: async () => true });
    const item = { ...publish(), visualEvidence: { ...rule, mode: 'optional' } };
    const result = await engine.run(plan(item), binding);
    assert.notEqual(result.status, 'SUCCEEDED');
    assert.equal(journal.pending(context.profile).stepId, 'published');
    assert.deepEqual(calls.dispatch, ['published']);
  }
});

test('no ID-only fallback for publishing, even with approval', async t => {
  const item = publish();
  item.action.target.testId = 'submit';
  const { engine, calls } = setup(t, { inspect: req => ({ ...target(req), locatedBy: 'testId' }) }, { approve: async () => true });
  assert.equal((await engine.run(plan(item), binding)).status, 'NEEDS_REVIEW');
  assert.equal(calls.dispatch.length, 0);
});
