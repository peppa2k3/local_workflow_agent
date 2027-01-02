import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';
import { Mv3Host, Transport } from '@local-workflow/mv3-adapter';
import { context, binding, plan, step, publish } from '../../engine-core/test/fixture.mjs';
import v5 from '../../../local-workflow-agent/src/workflow/attempt-journal.js';

const peer = { profile: context.profile, clientId: randomUUID(), workerId: randomUUID() };
const command = { kind: 'dispatch', origin: context.origin, frameId: 0, scope: 'draft-dialog' };

test('delivery and claim are single use, stale or foreign results are rejected', async () => {
  const transport = new Transport();
  transport.poll(peer);
  const wait = transport.request(peer, command, new AbortController().signal, 1000);
  const { commandId } = transport.poll(peer);
  const reply = { ...peer, commandId, ok: true, value: 'sent' };
  assert.equal(transport.poll(peer), undefined);
  assert.equal(transport.receive('result', reply), false);
  for (const field of ['profile', 'clientId', 'workerId', 'commandId']) {
    assert.equal(transport.receive('claim', { ...reply, [field]: randomUUID() }), false);
  }
  assert.equal(transport.receive('claim', reply), true);
  assert.equal(transport.receive('claim', reply), false);
  assert.equal(transport.receive('result', reply), true);
  assert.equal(transport.receive('result', reply), false);
  assert.equal(await wait, 'sent');
});

test('stop, worker replacement and deadline invalidate old commands', async () => {
  for (const mode of ['abort', 'replace', 'timeout']) {
    const transport = new Transport(), controller = new AbortController();
    transport.poll(peer);
    const promise = transport.request(peer, command, controller.signal, mode === 'timeout' ? 25 : 1000);
    const { commandId } = transport.poll(peer);
    if (mode === 'abort') controller.abort();
    if (mode === 'replace') transport.poll({ ...peer, workerId: randomUUID() });
    await assert.rejects(promise, /worker_changed|call_interrupted/);
    assert.equal(transport.receive('claim', { ...peer, commandId }), false);
    assert.equal(transport.poll(peer), undefined);
  }
});

const input = { profile: peer.profile, origin: context.origin, intentId: binding.intentId, workflow: plan(step(),publish()) };
function init(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mv3-core-'));
  const database = join(dir, 'workflow.sqlite');
  const legacy = v5.createAttemptJournal(database);
  const options = { database, origins: [context.origin], isBusy: () => false };
  const hosts = [];
  function open() {
    const host = new Mv3Host(options);
    hosts.push(host);
    host.transport.poll(peer);
    return host;
  }
  t.after(() => {
    hosts.forEach(host => host.close());
    legacy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, legacy };
}
function answer(host, expected, value, ok = true) {
  const action = host.transport.poll(peer);
  assert.equal(action?.kind, expected);
  const reply = { ...peer, commandId: action.commandId };
  if (expected === 'dispatch') assert.equal(host.transport.receive('claim', reply), true);
  assert.equal(host.transport.receive('result', { ...reply, ok, value }), true);
}
async function preview(host) {
  const ready = host.prepare(input);
  answer(host, 'probe', { context, stage: 'EDIT' });
  return ready;
}

test('only a supported, approved and unexpired plan can start on the pinned worker', async t => {
  const host = init(t).open();
  await assert.rejects(host.prepare({ ...input, origin: 'https://other.test' }), /origin_not_allowed/);
  const invalid = await host.prepare({ ...input, workflow: plan({ ...step(), postcondition: undefined }) });
  assert.equal(invalid.issues[0].path, 'steps.0.postcondition');
  const wrong = step();
  wrong.action.type = 'type';
  assert.equal((await host.prepare({ ...input, workflow: plan(wrong) })).issues[0].code, 'unsupported_mv3_action');
  const { ticket } = await preview(host);
  assert.throws(() => host.start({ profile: peer.profile, ticket }), /approval_required/);
  host.transport.poll({ ...peer, workerId: randomUUID() });
  assert.throws(() => host.start({ profile: peer.profile, ticket, approvePublish: true }), /stale_preview/);
});

test('stop is tied to the run and a used preview cannot start another execution', async t => {
  const host = init(t).open();
  const { ticket } = await preview(host);
  const request = { ticket, profile: peer.profile, approvePublish: true };
  const { executionId } = host.start(request);
  assert.throws(() => host.start(request), /profile_busy/);
  assert.throws(() => host.stop({ profile: peer.profile, executionId: randomUUID() }), /stale_run/);
  host.stop({ profile: peer.profile, executionId });
  await tick();
  assert.equal(host.status(peer.profile).result.status, 'CANCELLED_CONFIRMED');
  assert.throws(() => host.start(request), /stale_preview/);
  assert.equal(host.transport.poll(peer), undefined);
});

test('after lost ACK, persisted v6 fence blocks v5 and restart allows only readback', async t => {
  const { open, legacy } = init(t);
  const first = open();
  const { ticket } = await preview(first);
  first.start({ profile: peer.profile, ticket, approvePublish: true });
  answer(first, 'inspect', { snapshot: { context, stage: 'EDIT', markers: [] }, matches: 1,
    actionable: true, effect: 'reversible_navigation', targetToken: 'valid' });
  await tick();
  answer(first, 'dispatch', null, false);
  await tick();
  answer(first, 'observe', null, false);
  await tick();
  assert.equal(first.status(peer.profile).result.status, 'UNKNOWN_OUTCOME');
  first.close();
  assert.equal(legacy.pendingV6(context.profile), true);
  const restored = open();
  await assert.rejects(restored.prepare({ ...input, intentId: 'fresh' }), /pending_intent/);
  const review = await preview(restored);
  assert.equal(review.reconcile, true);
  restored.start({ profile: peer.profile, ticket: review.ticket });
  answer(restored, 'observe', { context, stage: 'REVIEW', markers: ['REVIEW-panel'] });
  await tick();
  assert.equal(restored.status(peer.profile).result.reason, 'resume_required');
  assert.equal(legacy.pendingV6(context.profile), false);
  assert.equal(restored.transport.poll(peer), undefined);
});

const recordingTarget = { profile: context.profile, origin: context.origin, scope: 'draft-dialog' };
const recorder = { ...peer, recorderV6: 1 };
const observed = { operation: 'navigate', name: 'Tiếp', unique: true, before: 'EDIT', after: 'REVIEW', marker: 'panel' };

async function beginCapture(host) {
  host.transport.poll(recorder);
  const pending = host.beginRecording(recordingTarget);
  answer(host, 'probe', { context, stage: 'EDIT' });
  await tick();
  const request = host.transport.poll(recorder);
  assert.equal(request.kind, 'record-start');
  assert.equal(request.entityKey, context.entityKey);
  assert.equal(request.documentId, context.documentId);
  assert.equal(request.tabId, context.tabId);
  assert.equal(host.transport.receive('result', { ...peer, commandId: request.commandId, ok: true, value: true }), true);
  const session = await pending;
  assert.equal(session.recordingId, request.recordingId);
  assert.deepEqual(host.status(context.profile).recording, session);
  return { profile: context.profile, recordingId: session.recordingId };
}

test('recorder requires a capable peer and allowed origin, locks the profile and invalidates previews', async t => {
  const host = init(t).open();
  const { ticket } = await preview(host);
  await assert.rejects(host.beginRecording(recordingTarget), /recorder_unavailable/);
  host.transport.poll(recorder);
  await assert.rejects(host.beginRecording({ ...recordingTarget, origin: 'https://other.test' }), /origin_not_allowed/);
  const session = await beginCapture(host);
  assert.equal(host.active(peer.profile), true);
  assert.throws(() => host.start({ profile: peer.profile, ticket, approvePublish: true }), /profile_busy/);
  await assert.rejects(host.prepare(input), /profile_busy/);
  await assert.rejects(host.endRecording({ ...session, recordingId: randomUUID() }), /stale_recording/);
  const end = host.endRecording(session);
  await assert.rejects(host.endRecording(session), /profile_busy/);
  answer(host, 'record-stop', [observed, {
    operation: 'publish', name: 'Đăng', unique: true, before: 'REVIEW', after: 'PUBLISHED', marker: 'published'
  }]);
  const { workflow } = await end;
  assert.equal(workflow.steps[1].action.effect, 'irreversible');
  assert.equal(workflow.steps[1].stepId, 'published');
  assert.equal(host.active(peer.profile), false);
  assert.throws(() => host.start({ profile: peer.profile, ticket, approvePublish: true }), /stale_preview/);
  await assert.rejects(host.endRecording(session), /stale_recording/);
  assert.equal(host.transport.poll(peer), undefined);
});

test('ambiguous button, unchanged stage or missing evidence produce non-runnable drafts', async t => {
  const host = init(t).open();
  for (const change of [{ unique: false }, { after: 'EDIT' }, { marker: null }]) {
    const session = await beginCapture(host);
    const end = host.endRecording(session);
    answer(host, 'record-stop', [{ ...observed, ...change }]);
    const { workflow } = await end;
    const result = await host.prepare({ ...input, workflow });
    assert.equal(result.ok, false);
    assert.ok(result.issues[0].path.startsWith('steps.0.'));
    assert.equal(host.transport.poll(peer), undefined);
  }
});

test('reject unexpected recording payloads, discard without making a plan and block the wrong worker', async t => {
  const host = init(t).open();
  for (const payload of [null, [{ ...observed, receipt: 'fake' }], Array(33).fill(observed)]) {
    const session = await beginCapture(host);
    const end = host.endRecording(session);
    answer(host, 'record-stop', payload);
    await assert.rejects(end, /invalid_recording/);
    assert.equal(host.active(peer.profile), false);
  }
  const session = await beginCapture(host);
  host.transport.poll({ ...recorder, workerId: randomUUID() });
  await assert.rejects(host.endRecording(session), /bridge_unavailable/);
  host.transport.poll(recorder);
  const discard = host.endRecording({ ...session, discard: true });
  answer(host, 'record-stop', [observed]);
  assert.deepEqual(await discard, { discarded: true });
});

test('recording lock expires even if the dashboard goes away', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const host = init(t).open();
  const session = await beginCapture(host);
  t.mock.timers.tick(120001);
  assert.equal(host.active(peer.profile), false);
  await assert.rejects(host.endRecording(session), /stale_recording/);
});

test('required OCR without explicit local permission is rejected before any extension call', async t => {
  const host = init(t).open();
  host.transport.poll({ ...peer, visualV6: 1 });
  const visualEvidence = { mode: 'required', roi: 'panel', before: 'Editing', after: 'Review' };
  await assert.rejects(host.prepare({ ...input, workflow: plan({ ...step(), visualEvidence }) }), /visual_unavailable/);
  assert.equal(host.status(peer.profile).visualEnabled, false);
  assert.equal(host.transport.poll(peer), undefined);
});

test('an older extension cannot silently ignore a required button identifier', async t => {
  const host = init(t).open();
  const item = step();
  item.action.target.testId = 'step-action';
  await assert.rejects(host.prepare({ ...input, workflow: plan(item) }), /bridge_update_required/);
  assert.equal(host.transport.poll(peer), undefined);
});

test('restart restores the exact plan, reconciles without a click and requires fresh publish approval', async t => {
  const { open } = init(t);
  const first = open();
  const { ticket } = await preview(first);
  first.start({ profile: context.profile, ticket, approvePublish: true });
  answer(first, 'inspect', { snapshot: { context, stage: 'EDIT', markers: ['EDIT-panel'] }, matches: 1,
    actionable: true, effect: 'reversible_navigation', targetToken: 'navigation' });
  await tick();
  answer(first, 'dispatch', null, false);
  await tick();
  answer(first, 'observe', null, false);
  await tick();
  const pending = first.status(peer.profile).recovery;
  assert.equal(pending.reconcile, true);
  assert.equal(pending.stepId, 'review');
  first.close();

  const second = open();
  const request = { profile: context.profile, attemptId: pending.attemptId };
  assert.equal(second.status('another').recovery, null);
  assert.throws(() => second.recover({ ...request, profile: 'another' }), /stale_checkpoint/);
  assert.throws(() => second.recover({ ...request, attemptId: randomUUID() }), /stale_checkpoint/);
  const data = second.recover(request);
  assert.deepEqual(data.workflow, input.workflow);
  assert.equal(data.intentId, binding.intentId);
  assert.equal(data.tabId, context.tabId);
  assert.equal(data.frameId, context.frameId);
  assert.equal(data.origin, context.origin);
  assert.equal(data.approvePublish, undefined);
  assert.equal(second.transport.poll(peer), undefined);
  const changed = structuredClone(input);
  changed.workflow.steps[0].policy.deadlineMs++;
  const reject = second.prepare(changed);
  answer(second, 'probe', { context, stage: 'REVIEW' });
  await assert.rejects(reject, /intent_conflict/);
  for (const key of ['documentId', 'entityKey']) {
    const wrong = second.prepare(input);
    answer(second, 'probe', { context: { ...context, [key]: 'different' }, stage: 'REVIEW' });
    await assert.rejects(wrong, /intent_conflict/);
  }
  const fresh = await preview(second);
  assert.equal(fresh.reconcile, true);
  assert.equal(fresh.publish, false);
  second.start({ profile: peer.profile, ticket: fresh.ticket, approvePublish: true });
  answer(second, 'observe', { context, stage: 'REVIEW', markers: ['REVIEW-panel'] });
  await tick();
  assert.equal(second.transport.poll(peer), undefined);
  assert.equal(second.status(peer.profile).result.reason, 'resume_required');
  second.close();

  const third = open();
  const resume = third.status(peer.profile).recovery;
  assert.equal(resume.stepId, 'published');
  assert.equal(resume.reconcile, false);
  const check = third.prepare(input);
  answer(third, 'probe', { context, stage: 'REVIEW' });
  const info = await check;
  assert.equal(info.resumeStep, 'published');
  assert.equal(info.publish, true);
  assert.throws(() => third.start({ profile: peer.profile, ticket: info.ticket }), /approval_required/);
  third.start({ profile: peer.profile, ticket: info.ticket, approvePublish: true });
  await tick(); // the committed navigation is replayed before inspecting the remaining step
  answer(third, 'inspect', { snapshot: { context, stage: 'REVIEW', markers: ['REVIEW-panel'] },
    actionable: true, matches: 1, effect: 'irreversible', targetToken: 'publish' });
  await tick();
  answer(third, 'dispatch', 'sent');
  await tick();
  answer(third, 'observe', { context, stage: 'PUBLISHED', markers: ['PUBLISHED-panel'],
    receipt: { id: 'receipt', intentId: binding.intentId, entityKey: context.entityKey, stepId: 'published' } });
  await tick();
  const done = third.status(peer.profile);
  assert.equal(done.result.status, 'SUCCEEDED');
  assert.deepEqual(done.result.trace.filter(e => e.phase === 'DISPATCHING').map(e => e.stepId), ['published']);
  assert.equal(done.pending, null);
  assert.equal(done.recovery, null);
  assert.throws(() => third.recover(request), /stale_checkpoint/);
});
