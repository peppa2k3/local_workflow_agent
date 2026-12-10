const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => sessionStorage.setItem('workflow-studio-handoff', JSON.stringify({
      type:'video', value:'https://www.youtube.com/watch?v=abcdefghijk', label:'Fixture video'
    })));
    await page.route('http://studio.test/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/scenarios') return route.fulfill({ json:{ names:['demo'] } });
      if (url.pathname === '/api/scenarios/demo') return route.fulfill({ json:{ name:'Demo', variables:{ caption:'Giữ lại' }, steps:[{ action:'wait', ms:10 }] } });
      if (url.pathname === '/api/profiles') return route.fulfill({ json:{ profiles:[{ directory:'Default', name:'Default', extensionConnected:true }], defaultProfile:'Default', schedules:[], capabilities:['variables-v1'], automationEnabled:true } });
      if (url.pathname === '/') return route.fulfill({ path:path.join(__dirname,'../local-workflow-agent/dashboard/index.html') });
      if (url.pathname === '/issues.js') return route.fulfill({ status:200, contentType:'text/javascript', body:'' });
      return route.fulfill({ status:404 });
    });
    await page.goto('http://studio.test/?handoff=1');
    await page.getByLabel('Tên biến 2').waitFor();
    assert.equal(await page.getByLabel('Tên biến 1').inputValue(),'caption');
    assert.equal(await page.getByLabel('Giá trị biến 1').inputValue(),'Giữ lại');
    assert.equal(await page.getByLabel('Tên biến 2').inputValue(),'video_url');
    assert.equal(await page.getByLabel('Giá trị biến 2').inputValue(),'https://www.youtube.com/watch?v=abcdefghijk');
    assert.equal(await page.evaluate(() => location.search),'');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('workflow-studio-handoff')),null);
    assert.deepEqual(errors,[]);
    console.log('Workflow handoff: selected video is consumed into scenario variables while existing values remain intact');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
