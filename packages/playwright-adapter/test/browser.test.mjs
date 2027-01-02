import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import region from '../../../chrome-reels-extension/v6-region.js';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { StepEngine } from '@local-workflow/engine-core';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';
import { PlaywrightAdapter } from '@local-workflow/playwright-adapter';
import { binding, context, plan, publish, step } from '../../engine-core/test/fixture.mjs';

let browser;
before(async () => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chromium' });
});
after(async () => browser?.close());

// This mock owns its own stage transitions and counters, independent of the runner.
function html(fault, indirect) {
  return `<!doctype html><meta charset="utf-8">
    <button onclick="window.wrong++">Tiếp</button>
    <section data-testid="draft-dialog" data-wf-entity="draft-1" data-wf-stage="EDIT">
      <h2 data-wf-marker="EDIT-panel">Edit</h2>
      <div data-wf-public="true" data-wf-visual="panel" style="width:300px;line-height:64px;text-align:center;background:white;color:black;font:bold 32px/64px Arial">Editing</div>
      <button data-testid="continue" data-wf-action="navigate">Tiếp</button>
    </section>
    <script>
      window.wrong = 0;
      window.clicks = [];
      const root = document.querySelector('section');
      const marker = root.querySelector('h2');
      const button = root.querySelector('button');
      const fault = ${JSON.stringify(fault)};
      const label = root.querySelector('[data-wf-visual]');
      if (fault === 'vietnamese') label.textContent = 'Chỉnh sửa';
      if (fault === 'private') label.dataset.wfPrivate = 'true';
      if (fault === 'popup') root.insertAdjacentHTML('beforeend','<div role="alertdialog">Modal</div>');
      if (fault === 'busy') {
        root.setAttribute('aria-busy', 'true');
        setTimeout(() => root.removeAttribute('aria-busy'), 350);
      }
      if (fault === 'rename') button.textContent = 'Continue';
      if (fault === 'conflict') root.insertAdjacentHTML('beforeend','<button data-testid="other">Tiếp</button>');
      if (fault === 'duplicate') root.append(button.cloneNode(true));
      if (fault === 'wrong-draft') root.dataset.wfEntity = 'draft-2';
      if (fault === 'overlay') {
        const overlay = document.createElement('aside');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:10;background:lightgray';
        document.body.append(overlay);
        setTimeout(() => overlay.remove(), 250);
      }
      root.onclick = event => {
        if (!event.target.matches('button')) return;
        const stage = root.dataset.wfStage;
        window.clicks.push(stage);
        if (fault === 'rerender') {
          button.replaceWith(button.cloneNode(true));
          root.insertAdjacentHTML('beforeend','<div role="status">Success</div>');
          return;
        }
        setTimeout(() => {
          const next = stage === 'EDIT' && ${indirect} ? 'DETAILS'
            : stage === 'REVIEW' ? 'PUBLISHED' : 'REVIEW';
          root.dataset.wfStage = next;
          if (fault === 'swap') root.dataset.wfEntity = 'draft-2';
          marker.dataset.wfMarker = next + '-panel';
          marker.textContent = next;
          label.textContent = fault === 'vietnamese' ? 'Xem lại' : fault === 'lie' ? 'Editing' :
            ({ DETAILS: 'Details', REVIEW: 'Review', PUBLISHED: 'Published' })[next];
          if (fault === 'hidden') marker.hidden = true;
          if (next === 'REVIEW') {
            button.textContent = 'Đăng';
            button.dataset.wfAction = 'publish';
          }
          if (next === 'PUBLISHED' && fault !== 'opaque') {
            Object.assign(root.dataset, {
              wfReceipt: 'post-101', wfIntent: 'job-1', wfStep: 'published', wfReceiptEntity: 'draft-1'
            });
            button.remove();
          }
        }, 65);
      };
    </script>`;
}

async function fixture(t, { indirect = false, fault = '', iframe = false, allowPublish = true, allowVisual = false } = {}) {
  const page = await browser.newPage();
  const body = html(fault, indirect);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== context.origin) return route.abort();
    return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: iframe && url.pathname === '/' ? '<iframe src="/form" height="400"></iframe>' : body });
  });
  await page.goto(context.origin);
  const frame = page.frames()[iframe ? 1 : 0];
  const run = { ...binding, context: { ...context, frameId: iframe ? 1 : 0 } };
  const adapter = await PlaywrightAdapter.bind(frame, {
    context: run.context, scope: 'draft-dialog', allowPublish, allowVisual
  });
  const journal = new SqliteJournal(':memory:');
  t.after(async () => {
    journal.close();
    await adapter.close();
    await page.close();
  });
  const steps = indirect ? [step('EDIT', 'DETAILS'), step('DETAILS', 'REVIEW')] : [step()];
  const input = plan(...steps, publish());
  for (const item of input.steps) {
    item.policy.deadlineMs = ['opaque', 'hidden', 'rerender'].includes(fault) ? 1000 : 3500;
  }
  const read = () => frame.evaluate(() => ({
    clicks: window.clicks, wrong: window.wrong, stage: document.querySelector('section').dataset.wfStage
  }));
  const execute = (approve = async () => true) =>
    new StepEngine({ adapter, journal, approve }).run(input, run);
  return { adapter, execute, read, page, frame, input };
}

for (const indirect of [false, true]) {
  test(indirect ? 'two Next clicks on the same node in an iframe' : 'direct review in a scoped dialog', async t => {
    const { execute, read } = await fixture(t, { indirect, iframe: indirect });
    for (let n = 0; n < 2; n++) {
      const result = await execute();
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(await read(), {
        clicks: indirect ? ['EDIT', 'DETAILS', 'REVIEW'] : ['EDIT', 'REVIEW'],
        stage: 'PUBLISHED', wrong: 0
      });
    }
  });
}

for (const [fault, status, clicks] of [
  ['duplicate', 'NEEDS_REVIEW', []],
  ['wrong-draft', 'NEEDS_REVIEW', []],
  ['swap', 'NEEDS_REVIEW', ['EDIT']],
  ['rerender', 'UNKNOWN_OUTCOME', ['EDIT']],
  ['hidden', 'UNKNOWN_OUTCOME', ['EDIT']],
  ['opaque', 'UNKNOWN_OUTCOME', ['EDIT', 'REVIEW']],
  ['overlay', 'SUCCEEDED', ['EDIT', 'REVIEW']]
]) {
  test('browser fault: ' + fault, async t => {
    const { execute, read } = await fixture(t, { fault });
    const result = await execute();
    assert.equal(result.status, status, JSON.stringify(result));
    const observed = await read();
    assert.deepEqual(observed.clicks, clicks);
    assert.equal(observed.wrong, 0);
  });
}

test('lost publication ACK recovers from the actual DOM without a second click', async t => {
  const { adapter, execute, read } = await fixture(t);
  const dispatch = adapter.dispatch.bind(adapter);
  adapter.dispatch = async (req, token) => {
    const result = await dispatch(req, token);
    if (req.step.action.type === 'publish') throw Error('simulated disconnect');
    return result;
  };
  const result = await execute();
  assert.equal(result.status, 'SUCCEEDED');
  assert.ok(result.trace.some(e => e.phase === 'RECONCILE_READ_ONLY'));
  assert.deepEqual((await read()).clicks, ['EDIT', 'REVIEW']);
});

test('changed target during approval is never clicked', async t => {
  const { execute, read, frame } = await fixture(t);
  const result = await execute(async () => {
    await frame.evaluate(() => {
      const button = document.querySelector('section button');
      button.replaceWith(button.cloneNode(true));
    });
    return true;
  });
  assert.equal(result.reason, 'target_changed');
  assert.deepEqual((await read()).clicks, ['EDIT']);
});

test('binding rejects a document replacement and a different origin', async t => {
  const { execute, page, read } = await fixture(t);
  await assert.rejects(PlaywrightAdapter.bind(page.mainFrame(), {
    context: { ...context, origin: 'https://other.test' }, scope: 'draft-dialog'
  }), /frame_binding_mismatch/);
  await page.reload();
  assert.equal((await execute()).status, 'FAILED_BEFORE_DISPATCH');
  assert.deepEqual((await read()).clicks, []);
});

test('disabled publication capability cannot be overridden by the workflow', async t => {
  const { execute, read } = await fixture(t, { allowPublish: false });
  assert.equal((await execute()).status, 'FAILED_BEFORE_DISPATCH');
  assert.deepEqual((await read()).clicks, ['EDIT']);
});

for (const [fault, success] of [['busy', true], ['popup', false], ['rename', true], ['conflict', false]]) {
  test('conservative browser guard: ' + fault, async t => {
    const { input, execute, read } = await fixture(t, { fault });
    input.steps[0].action.target.testId = 'continue';
    const result = await execute();
    assert.equal(result.status === 'SUCCEEDED', success, JSON.stringify(result));
    if (fault === 'rename') assert.ok(result.trace.some(e => e.phase === 'LOCATED_BY_TEST_ID'));
    if (fault === 'busy') assert.ok(result.trace.some(e => e.phase === 'WAIT_LOADING'));
    assert.deepEqual((await read()).clicks, success ? ['EDIT', 'REVIEW'] : []);
  });
}

const ocr = spawnSync('tesseract', ['--list-langs'], { encoding: 'utf8' });
const skip = !process.env.CI && !ocr.stdout?.split(/\s+/).includes('eng') && 'Install local Tesseract with eng';
const caption = { EDIT: 'Editing', DETAILS: 'Details', REVIEW: 'Review', PUBLISHED: 'Published' };
for (const [fault, indirect, expected, count] of [
  ['', false, 'verified', 2], ['', true, 'verified', 3],
  ['lie', false, 'visual_conflict', 1], ['private', false, 'visual_unavailable', 0]
]) {
  test('real cropped OCR: ' + (fault || (indirect ? 'indirect' : 'direct')), { skip }, async t => {
    const { input, execute, read } = await fixture(t, { fault, indirect, allowVisual: true });
    for (const step of input.steps) {
      step.policy.deadlineMs = 8000;
      step.visualEvidence = {
        roi: 'panel', mode: 'required', language: 'eng', minConfidence: 80,
        before: caption[step.precondition.stage], after: caption[step.postcondition.stage]
      };
    }
    const result = await execute();
    assert.equal(result.reason, expected, JSON.stringify(result));
    assert.equal((await read()).clicks.length, count);
    assert.ok(!JSON.stringify(result).includes('Editing'));
    if (!fault) assert.equal(result.trace.filter(e => e.visual?.status === 'match').length, count * 2);
  });
}

test('a public region intersecting an input, even under a transparent overlay, cannot be captured', async t => {
  const { input, execute, frame, read } = await fixture(t, { allowVisual: true });
  await frame.evaluate(() => {
    const rect = document.querySelector('[data-wf-visual]').getBoundingClientRect();
    const node = document.createElement('input');
    Object.assign(node.style, { position: 'fixed', top: rect.top + 'px', left: rect.left + 'px', pointerEvents: 'none' });
    document.body.append(node);
  });
  input.steps[0].visualEvidence = { roi: 'panel', mode: 'required', before: 'Editing', after: 'Review' };
  assert.equal((await execute()).reason, 'visual_unavailable');
  assert.deepEqual((await read()).clicks, []);
});

test('OCR disagreement holds the step until a fresh read-only reconciliation, never repeats the click', { skip }, async t => {
  const { input, execute, read, frame } = await fixture(t, { fault: 'lie', allowVisual: true });
  input.steps.length = 1;
  input.steps[0].visualEvidence = { mode: 'required', roi: 'panel', before: 'Editing', after: 'Review', minConfidence: 80 };
  assert.equal((await execute()).reason, 'visual_conflict');
  await frame.locator('[data-wf-visual]').evaluate(node => { node.textContent = 'Review'; });
  const result = await execute();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.trace.map(e => e.phase), ['RECONCILE_READ_ONLY', 'OCR_AFTER', 'COMMITTED']);
  assert.deepEqual((await read()).clicks, ['EDIT']);
});

test('Vietnamese OCR preserves accents on a real transition', {
  skip: !process.env.CI && !ocr.stdout?.split(/\s+/).includes('vie') && 'Install local Tesseract with vie'
}, async t => {
  const { input, execute, read } = await fixture(t, { fault: 'vietnamese', allowVisual: true });
  input.steps.length = 1;
  input.steps[0].visualEvidence = {
    mode: 'required', language: 'vie', roi: 'panel', before: 'Chỉnh sửa', after: 'Xem lại', minConfidence: 80
  };
  const result = await execute();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual((await read()).clicks, ['EDIT']);
  assert.equal(result.trace.filter(e => e.visual?.status === 'match').length, 2);
});

test('even an opted-in label is excluded if it looks like an email address', async t => {
  const { input, execute, read, frame } = await fixture(t, { allowVisual: true });
  await frame.locator('[data-wf-visual]').evaluate(node => { node.textContent = 'private@example.test'; });
  input.steps[0].visualEvidence = { mode: 'required', roi: 'panel', before: 'Editing', after: 'Review' };
  assert.equal((await execute()).reason, 'visual_unavailable');
  assert.deepEqual((await read()).clicks, []);
});

test('temporary debugger viewport shift preserves the original anchor but cannot authorize a moved or replaced label', async t => {
  const { page, frame } = await fixture(t);
  await frame.evaluate(() => { document.body.style.marginTop = '10vh'; });
  const query = { scope: 'draft-dialog', entityKey: 'draft-1', origin: context.origin, stage: 'EDIT',
    roi: 'panel', key: 'attempt:before' };
  const original = await frame.evaluate(region, query);
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: viewport.height - 50 });
  const confirm = { ...query, confirm: true };
  const capturing = { ...confirm, duringCapture: true };
  const shifted = await frame.evaluate(region, capturing);
  assert.equal(shifted.y, original.y - 5);
  assert.deepEqual(await frame.evaluate(region, capturing), shifted);
  assert.equal(await frame.evaluate(region, confirm), null);
  await page.setViewportSize(viewport);
  assert.deepEqual(await frame.evaluate(region, confirm), original);
  await frame.locator('[data-wf-visual]').evaluate(el => { el.style.transform = 'translateY(1px)'; });
  assert.equal(await frame.evaluate(region, capturing), null);
  await frame.locator('[data-wf-visual]').evaluate(el => {
    el.style.transform = '';
    el.replaceWith(el.cloneNode(true));
  });
  assert.equal(await frame.evaluate(region, confirm), null);
});
