const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { createCommandApi } = require('../control-server/src/commands');
const { fixture } = require('./helpers/remote');

(async () => {
  const f = await fixture(createCommandApi);
  const owner = f.alice.id, clipId = 'a'.repeat(64);
  const devices = ['Máy A', 'Máy B'].map(name => f.store.put('device', {
    id: randomUUID(), owner, name, lastSeen: Date.now(),
    metadata: {
      allowScenarioPool: true,
      profiles: [{ directory: 'Default', name: 'Chính' }, { directory: 'Profile 2', name: 'Phụ' }],
      scenarios: [
        { name: 'first', variables: ['video_url', 'caption'] },
        { name: 'second', variables: ['video_url', 'caption'],
          clipTargets: [{ id: clipId, index: 0, action: 'upload' }] },
        { name: 'no-url', variables: ['caption'] },
      ],
    },
  }, owner));
  const shared = f.store.put('scenarioPool', {
    id: randomUUID(), owner, name: 'Chung', revision: 2,
    document: { variables: { video_url: '', caption: '' }, steps: [{ action: 'wait', ms: 5 }] },
  }, owner);
  const videoId = 'abcdefghijk';
  const video = f.store.put('video', {
    id: randomUUID(), owner, video_id: videoId, video_url: 'https://www.youtube.com/watch?v=' + videoId,
    title: 'Mẫu thử', source_name: 'Máy A', source_device_id: devices[0].id, type_topic: 'test',
    tags: ['#test'], used: false, job_ids: [], checks: {},
  }, owner);
  f.store.put('videoIdentity', { id: JSON.stringify([owner, 'youtube', videoId]), record_id: video.id }, owner);

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const api = f.browser();
    await api('/api/login', { email: 'alice@example.test', password: 'long-password-alice' });
    const run = {
      type: 'run', deviceId: devices[1].id, profile: 'Profile 2', scenario: 'second',
      videoRecordId: video.id, variables: { video_url: video.video_url },
    };
    await api('/api/commands', { ...run, requestId: randomUUID(), clips: { [clipId]: 'wrong.mp4' } }, 409);
    await api('/api/commands', { ...run, requestId: randomUUID(), variables: { video_url: 'wrong' } }, 409);
    assert.deepEqual(f.store.get('video', video.id).job_ids, []);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(8000);
    await page.route('https://i.ytimg.com/**', route => route.abort());
    const nav = path => page.locator('.main-nav a[href="' + path + '"]').click();
    const caption = page.getByLabel('Giá trị caption', { exact: true });
    const current = () => page.locator('#device-name').textContent();
    const chooseVideo = () => page.locator('.video-dispatch').click();
    const runs = () => f.store.list('command', owner).filter(cmd => cmd.type === 'run');
    const status = text => page.locator('#scenarios-pool [role=status]').filter({ hasText: text }).waitFor();
    const form = page.locator('#dispatch');
    const assertFits = async () => {
      for (const width of [320, 390, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), page.url() + ' at ' + width);
      }
    };
    await page.goto(f.origin + '/devices');
    await page.fill('[name=email]', 'alice@example.test');
    await page.fill('[name=password]', 'long-password-alice');
    await page.click('#login-form button');
    await page.locator('#account').waitFor();
    await nav('/library');
    await page.locator('#device').selectOption(devices[1].id);
    await page.locator('#scenario').selectOption('second');
    await assertFits();
    await chooseVideo();
    await form.waitFor();
    assert.equal(await current(), 'Máy B');
    assert.equal(await page.inputValue('#run-scenario'), 'second');
    await page.selectOption('#run-profile', 'Profile 2');
    await page.check('[data-variable=caption]');
    await caption.fill('Giữ nguyên');
    await page.click('#schedule-later');
    const time = await page.inputValue('#schedule-at');
    await nav('/library');
    await page.locator('.video-card').waitFor();
    assert.equal(await page.inputValue('#device'), devices[1].id);
    assert.equal(await page.inputValue('#scenario'), 'second');
    await nav('/devices');
    await form.waitFor();
    assert.equal(await caption.inputValue(), 'Giữ nguyên');
    await page.click('#remove-source');
    assert.equal(await caption.inputValue(), 'Giữ nguyên');
    assert.equal(await page.inputValue('#schedule-at'), time);

    // Only the remote file browser is simulated. Commands use the real HTTP API and SQLite.
    await page.route('**/api/commands**', route => {
      const req = route.request();
      if (req.method() === 'POST' && req.postDataJSON().type === 'browseClips')
        return route.fulfill({ json: {} });
      if (new URL(req.url()).searchParams.has('request'))
        return route.fulfill({ json: { commands: [{ state: 'succeeded', result: { clips: { names: ['a.mp4'] } } }] } });
      return route.continue();
    });
    await page.getByRole('button', { name: /Chọn clip · Bước/ }).click();
    await page.getByRole('button', { name: 'Dùng clip' }).click();
    await nav('/scenarios-pool');
    await page.getByText('Quay về giao việc').click();
    await page.locator('#variables').getByText('a.mp4').waitFor();
    await nav('/library');
    await chooseVideo();
    await form.waitFor();
    assert(await page.isDisabled('#run'));
    assert(await page.isDisabled('#schedule-create'));
    await page.getByRole('button', { name: 'Bỏ chọn', exact: true }).click();
    assert(await page.isEnabled('#schedule-create'));
    await page.selectOption('#run-scenario', 'no-url');
    assert(await page.isDisabled('#run'));
    assert.match(await page.textContent('#dispatch-warning'), /video_url/);

    await nav('/scenarios-pool');
    await page.locator('.pool-item button.primary').click();
    await form.waitFor();
    assert.equal(await current(), 'Máy B');
    assert.equal(await page.inputValue('#run-profile'), 'Profile 2');
    assert.equal(await page.inputValue('#run-scenario'), 'pool-' + shared.id);
    assert.equal(await caption.inputValue(), '');
    await page.check('[data-variable=caption]');
    await caption.fill('Từ kho kịch bản');
    await nav('/library');
    await chooseVideo();
    await form.waitFor();
    assert.equal(await caption.inputValue(), 'Từ kho kịch bản');
    assert.equal(await page.inputValue('#schedule-at'), time);
    assert.match(await page.textContent('#source-video'), /Mẫu thử/);
    await assertFits();
    page.once('dialog', dialog => dialog.dismiss());
    await page.click('#schedule-create');
    assert.equal(runs().length, 0);
    page.on('dialog', dialog => dialog.accept());
    await page.click('#schedule-create');
    await page.locator('#source-row').waitFor({ state: 'hidden' });
    assert.equal(runs().length, 1);
    const [job] = runs();
    assert.equal(job.deviceId, devices[1].id);
    assert.equal(job.payload.profile, 'Profile 2');
    assert.equal(job.payload.pool.revision, 2);
    assert.deepEqual(job.payload.variables, { video_url: video.video_url, caption: 'Từ kho kịch bản' });
    assert.equal(job.payload.scheduledAt, new Date(time).getTime());
    assert.equal(job.videoRecord, video.id);
    assert.deepEqual(f.store.get('video', video.id).job_ids, [job.id]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('control.dispatch.alice@example.test')), null);
    await nav('/library');
    await page.locator('.video-badges').getByText('Đã giao').waitFor();
    assert(await page.locator('.video-dispatch').isDisabled());
    await page.selectOption('#device', devices[0].id);
    await page.selectOption('#scenario', 'first');
    await page.getByRole('link', { name: 'Xem lịch sử' }).click();
    await page.locator('#history article').first().waitFor();
    assert.equal(await current(), 'Máy B');
    await page.click('#resume-draft');
    await form.waitFor();
    assert.equal(await current(), 'Máy A');
    assert.equal(await page.inputValue('#run-profile'), 'Default');
    assert.equal(await caption.inputValue(), '');

    // Revision changes must never select the first local scenario as a fallback.
    await nav('/scenarios-pool');
    await page.locator('.pool-item').waitFor();
    f.store.put('scenarioPool', { ...shared, revision: 3 }, owner);
    await page.locator('.pool-item button.primary').click();
    await form.waitFor();
    assert.equal(await page.inputValue('#run-scenario'), '');
    assert(await page.isDisabled('#run'));
    await page.click('#reset-draft');

    // Simulate a lost response after server acceptance for the second device.
    const posts = [];
    await page.route('**/api/commands', async route => {
      const request = route.request().postDataJSON();
      posts.push(request);
      if (request.deviceId === devices[1].id && posts.filter(p => p.deviceId === request.deviceId).length === 1) {
        const response = await route.fetch();
        assert(response.ok());
        return route.abort();
      }
      await route.continue();
    });
    for (const device of devices) f.store.put('device', { ...device, lastSeen: Date.now() }, owner);
    await nav('/scenarios-pool');
    await page.getByRole('button', { name: 'Gửi nhiều máy' }).click();
    await page.locator('.pool-target select').first().selectOption('Profile 2');
    await page.getByRole('button', { name: 'Chọn tất cả máy đủ điều kiện' }).click();
    assert.equal(await page.locator('.pool-target select').first().inputValue(), 'Profile 2');
    const send = page.getByRole('button', { name: /Gửi kịch bản đã lưu/ });
    await send.click();
    await status('Đã gửi 1/2');
    assert.equal(await page.locator('.pool-target input:checked').count(), 1);
    await send.click();
    await status('Đã gửi 1/1');
    assert.equal(posts.length, 3);
    assert.deepEqual(posts[2], posts.find(p => p.deviceId === devices[1].id));
    assert.equal(runs().length, 3);
    await page.getByRole('link', { name: 'Lịch sử · Máy B' }).click();
    await page.locator('#history article').first().waitFor();
    assert.equal(await current(), 'Máy B');
    assert.deepEqual(errors, []);
    console.log('Control dispatch: device, clip, video, pool revisions, schedule, responsive UI and partial retry passed');
  } finally {
    await browser.close();
    await f.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
