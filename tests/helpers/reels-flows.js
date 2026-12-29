const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createActivityStore } = require('../../local-workflow-agent/src/storage/activity-store');
const { createScenarioStore } = require('../../local-workflow-agent/src/workflow/scenario-store');
const { createWorkflows } = require('../../local-workflow-agent/src/workflow/workflows');
const { videoReceipt } = require('../../local-workflow-agent/src/integrations/remote/remote-executor');
const { validReceipt } = require('../../control-server/src/assignment');

// The page replaces its footer asynchronously. The first indirect transition has
// identical button names on both sides, and the publication notice lasts < 500 ms.
function fixture(indirect, uploadLabel = 'Tải video lên cho Thước phim') {
  return '<button id="create">Tạo thước phim</button><input type="file" hidden id="pick">' +
    '<div role="status">Đã đăng thước phim <a href="/reel/99/">Bài cũ</a></div>' +
    '<script>const uploadLabel=' + JSON.stringify(uploadLabel) + ';const indirect=' + indirect + ';(' + function render() {
      window.stats = { next: 0, posts: 0, text: '' };
      const create = document.querySelector('#create'), pick = document.querySelector('#pick');
      create.onclick = () => {
        if (!indirect) return pick.click();
        create.textContent = uploadLabel;
        create.onclick = () => pick.click();
      };
      pick.onchange = () => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.innerHTML = '<div data-file-name="' + pick.files[0].name + '">Video</div><section></section><footer></footer>';
        document.body.append(dialog);
        function editor() {
          dialog.querySelector('section').innerHTML = '<div role="presentation" aria-label="Mô tả thước phim của bạn..."><textarea></textarea></div>';
        }
        if (!indirect) editor();
        function next() {
          const final = stats.next === (indirect ? 2 : 1);
          if (final && indirect) editor();
          const footer = dialog.querySelector('footer');
          footer.innerHTML = '<button>' + (final ? 'Đăng' : 'Tiếp') + '</button>';
          footer.firstChild.onclick = () => {
            if (!final) { stats.next++; setTimeout(next, 120); return; }
            stats.posts++;
            stats.text = dialog.querySelector('textarea').value;
            dialog.remove();
            const notice = document.createElement('div');
            notice.setAttribute('role', 'status');
            notice.innerHTML = 'Thước phim của bạn đã được đăng <a href="/reel/123?tracking=test">Xem</a>';
            document.body.append(notice); setTimeout(() => notice.remove(), 80);
          };
        }
        next();
      };
    }.toString() + ')()</script>';
}

module.exports = async function reelsFlows({ base, browserContext, tabs, job, context, temp, uploadFile, execute }) {
  for (const kind of ['direct', 'indirect']) {
    const indirect = kind === 'indirect';
    const scenario = structuredClone(require('../../local-workflow-agent/scenarios/downup-1-' + kind + '.json'));
    const reels = base + '/reels-' + kind;
    await browserContext.route(reels, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture(indirect) }));
    Object.assign(scenario.variables, { thu_muc_tai: temp, reels_url: reels, video_url: base + '/video' });
    const title = 'Mô tả thử nghiệm ' + kind;
    const activity = createActivityStore(path.join(temp, kind));
    const profile = scenario.profile;
    const runner = createWorkflows({ profiles: () => [{ directory: profile }], defaultProfile: profile,
      scenarios: createScenarioStore(temp), activity, downloadVideo: async () => ({
        verified: true, title, filePath: uploadFile, name: path.basename(uploadFile), id: 'fixture'
      }) });
    const s = runner.connect({ profile, clientId: 'test' });
    const run = runner.start(profile, scenario);
    context.fetch = async (url, init) => {
      if (url.endsWith('/attempt/prepare')) runner.prepareAttempt(s, JSON.parse(init.body));
      return { ok: true, json: async () => ({ running: s.running, runId: s.runId, attemptId: s.stepToken }) };
    };
    while (s.running) {
      for (let i = 0; i < 200 && s.localPending && !s.confirmation; i++) await delay(10);
      assert(!s.confirmation, s.confirmation?.message);
      const { step, tabId, runId } = runner.next(s, 2, 'worker', 5);
      assert(step && step.mode === 'execute', 'Expected a browser operation at ' + s.index);
      Object.assign(job, { tabId, runId, attemptId: step.attemptId, actionUrl: '', client: { profile, clientId: 'test' } });
      step.timeoutMs = 4000;
      step.navigationTimeoutMs = 4000;
      if (step.completion) step.completion.timeoutMs = 4000;
      const outcome = await execute(job, step);
      const pageUrl = tabs.get(job.tabId).page.url();
      runner.result(s, { ...outcome, ok: true, runId, id: step.id, attemptId: step.attemptId,
        token: step.token, tabId: job.tabId, actionUrl: job.actionUrl, pageUrl });
    }
    const done = runner.getRun(run.runId);
    assert.equal(done.state, 'succeeded', done.error);
    assert.equal(done.steps.at(-1).publicationUrl, base + '/reel/123');
    const receipt = videoReceipt(done);
    assert.equal(receipt?.kind, 'published');
    assert.equal(Object.values(activity.data.publications)[0].post_url, base + '/reel/123');
    const incomplete = structuredClone(done);
    incomplete.steps.at(-1).verification = 'unverified';
    assert.equal(videoReceipt(incomplete), undefined);
    assert.equal(validReceipt({ id: done.runId }, { ...done, receipt, steps: {} }), false);
    assert.equal(validReceipt({ id: done.runId }, { ...done, receipt, index: 0 }), false);
    assert(validReceipt({ id: done.runId }, { ...done, receipt }));
    const page = tabs.get(job.tabId).page;
    assert.deepEqual(await page.evaluate(() => window.stats), { next: indirect ? 2 : 1, posts: 1, text: title });
    if (!indirect) {
      await page.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', '<textarea id="limited" maxlength="3"></textarea><button id="fake">Post</button>');
        document.querySelector('#fake').onclick = () => {
          document.body.insertAdjacentHTML('beforeend',
            '<div role="status">Đã đăng thước phim <a href="/reel/99">Bài cũ</a></div>' +
            '<div role="status">Đã đăng thước phim <a href="https://other.test/reel/666">Sai trang</a></div>' +
            '<div role="alert">Đăng thất bại <a href="/reel/777">Xem lỗi</a></div>');
        };
      });
      context.fetch = async () => ({ ok: true, json: async () => ({ running: true, runId: job.runId }) });
      delete job.attemptId;
      const typed = { action: 'type', selector: '#limited', text: '123456', verifyText: true };
      await assert.rejects(execute(job, typed), error => error.type === 'text_mismatch');
      const final = scenario.steps.at(-1);
      const fake = { action: 'click', selector: '#fake', token: 'negative', completion: { ...final.completion, timeoutMs: 1000 } };
      await assert.rejects(execute(job, { ...fake, bindMedia: true, flowId: 'different' }), error => error.type === 'draft_changed');
      await assert.rejects(execute(job, fake), error => error.details?.unverified && error.details.type === 'completion_timeout');
      assert.equal(job.publicationUrl, undefined);
      console.log('Reels rejected truncated text, wrong draft, old IDs, cross-origin links and failure notices');
    }
    await page.close();
    console.log('Reels ' + kind + ': verified description, single post, transient link and video receipt OK');
  }
};

module.exports.fixture = fixture;
