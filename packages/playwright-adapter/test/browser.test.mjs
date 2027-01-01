import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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
      <button data-wf-action="navigate">Tiếp</button>
    </section>
    <script>
      window.wrong = 0;
      window.clicks = [];
      const root = document.querySelector('section');
      const marker = root.querySelector('h2');
      const button = root.querySelector('button');
      const fault = ${JSON.stringify(fault)};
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

async function fixture(t, { indirect = false, fault = '', iframe = false, allowPublish = true } = {}) {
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
    context: run.context, scope: 'draft-dialog', allowPublish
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
