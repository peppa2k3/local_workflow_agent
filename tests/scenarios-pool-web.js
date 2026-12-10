const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { fixture } = require('./helpers/remote');
const { createCommandApi } = require('../control-server/src/commands');

(async () => {
  const localEditor = fs.readFileSync(path.join(__dirname, '../local-workflow-agent/dashboard/src/controllers/index.js'), 'utf8');
  const fieldDefinitions = fs.readFileSync(path.join(__dirname, '../control-server/ui/pool/action-fields.js'), 'utf8');
  assert(fieldDefinitions.replace(/\r/g, '').includes(localEditor.slice(0, localEditor.indexOf('const $ =')).replace(/\r/g, '')), 'Pool action definitions must match the local editor');
  const f = await fixture(createCommandApi);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ids = [randomUUID(), randomUUID()];
    ids.forEach((id, i) => f.store.put('device', { id, owner: f.alice.id, name: 'Local ' + (i + 1),
      lastSeen: Date.now(), revoked: false, metadata: { allowScenarioPool: true,
        profiles: [{ directory: 'Default', name: 'Default' }], scenarios: [] } }, f.alice.id));
    const page = await browser.newPage(), errors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(f.origin + '/scenarios-pool');
    await page.locator('[name=email]').fill('alice@example.test');
    await page.locator('[name=password]').fill('long-password-alice');
    await page.locator('#login-form button').click();
    const panel = page.locator('#scenarios-pool');
    await panel.waitFor();
    await panel.getByRole('button', { name: 'Tạo mới', exact: true }).click();
    assert.equal(await page.locator('.main-nav [aria-current="page"]').getAttribute('href'), '/scenarios-pool');
    await panel.getByLabel('Tên kịch bản', { exact: true }).fill('Shared <script>');
    await panel.getByText('JSON nâng cao / nhập JSON', { exact: true }).click();
    await panel.getByLabel('Nội dung JSON', { exact: true }).fill('{"steps":[]}');
    assert(await panel.getByRole('button', { name: 'Lưu vào kho server', exact: true }).isDisabled());
    await panel.getByLabel('Nội dung JSON', { exact: true }).fill(JSON.stringify({ custom: { preserve: true }, variables: { caption: 'default' }, steps: [{ action: 'wait', ms: 5 }] }));
    await panel.getByRole('button', { name: 'Mở chi tiết bước 1', exact: true }).click();
    await panel.getByLabel('Mili giây', { exact: true }).fill('10');
    await panel.getByRole('button', { name: '＋ Thêm bước', exact: true }).click();
    await panel.getByLabel('Thao tác bước 2', { exact: true }).selectOption('type');
    await panel.getByLabel('Nội dung nhập', { exact: true }).fill('Caption: ');
    await panel.getByLabel('Chèn biến: Nội dung nhập', { exact: true }).selectOption('caption');
    assert.equal(JSON.parse(await panel.getByLabel('Nội dung JSON', { exact: true }).inputValue()).steps[1].text, 'Caption: {{caption}}');
    await panel.getByRole('button', { name: 'Lên bước 2', exact: true }).click();
    await panel.getByRole('button', { name: 'Xóa bước 1', exact: true }).click();
    const edited = JSON.parse(await panel.getByLabel('Nội dung JSON', { exact: true }).inputValue());
    assert.equal(edited.steps[0].ms, 10);
    assert.deepEqual(edited.custom, { preserve: true });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Visual editor must fit viewport');
    }
    await page.screenshot({ path: path.join(os.tmpdir(), 'scenarios-pool-editor.png'), fullPage: true });
    await panel.getByRole('button', { name: 'Lưu vào kho server', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: 'Đã lưu' }).waitFor();
    assert.equal(f.store.list('scenarioPool', f.alice.id).length, 1);
    await panel.getByRole('button', { name: 'Gửi chạy', exact: true }).click();
    await panel.getByText('Biến khi chạy (tùy chọn)', { exact: true }).click();
    page.on('dialog', dialog => dialog.accept());
    const selectors = panel.locator('label').filter({ has: page.locator('input[type=checkbox]') }).locator('select');
    assert.equal(await selectors.count(), 2);
    for (const select of await selectors.all()) await select.selectOption('Default');
    await panel.getByLabel('Thay biến khi chạy', { exact: false }).fill('{"caption":"shared run"}');
    await panel.getByRole('button', { name: 'Gửi kịch bản đã lưu' }).click();
    await panel.getByRole('status').filter({ hasText: 'Đã gửi 2/2' }).waitFor();
    const commands = f.store.list('command', f.alice.id);
    assert.equal(commands.length, 2);
    assert(commands.every(c => c.payload.variables.caption === 'shared run' && c.payload.pool.revision === 1));
    const later = new Date(Date.now() + 15 * 60000);
    const localTime = new Date(later.getTime() - later.getTimezoneOffset() * 60000).toISOString().slice(0,16);
    await panel.getByLabel('Ngày và giờ chạy', { exact: true }).fill(localTime);
    await panel.getByRole('button', { name: 'Gửi kịch bản đã lưu' }).click();
    await panel.getByRole('status').filter({ hasText: 'Đã gửi 2/2' }).waitFor();
    assert.equal(f.store.list('command', f.alice.id).filter(c => c.state === 'scheduled').length, 2);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Pool must fit viewport');
    }
    await page.screenshot({ path: path.join(os.tmpdir(), 'scenarios-pool-mobile.png'), fullPage: true });
    await panel.getByRole('button', { name: 'Chỉnh sửa', exact: true }).click();
    await panel.getByRole('button', { name: 'Xóa khỏi kho', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#scenarios-pool select').options.length === 1);
    assert.equal(f.store.list('scenarioPool', f.alice.id).length, 0);
    assert.equal(f.store.list('command', f.alice.id).length, 4);
    assert.deepEqual(errors, []);
    console.log('Scenarios pool UI: save, multi-local dispatch, overrides, responsive layout and deletion passed');
  } finally { await browser.close(); await f.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
