const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { fixture } = require('./helpers/remote');
const { createCommandApi } = require('../control-server/src/commands');
const { evaluate, topicsFrom } = require('../local-workflow-agent/src/scanner/checks');
const { settings } = require('../local-workflow-agent/src/scanner/scanner');
const { createRemoteClient } = require('../local-workflow-agent/src/integrations/remote/remote-client');
const { createScenarioStore } = require('../local-workflow-agent/src/workflow/scenario-store');
const { overrideVariables } = require('../local-workflow-agent/src/workflow/variables');
const c = require('../control-server/shared/remote-protocol');

(async () => {
  const f = await fixture(createCommandApi), dir = fs.mkdtempSync(path.join(os.tmpdir(),'listen-local-'));
  let remote, browser;
  function device(owner) {
    const id = randomUUID(), token = c.token();
    f.store.put('device',{ id,name:'Máy '+id.slice(0,4),owner:owner.id,tokenHash:c.hash(token),metadata:{},lastSeen:0 },owner.id);
    return {id,token};
  }
  const first=device(f.alice), second=device(f.alice), isolated=device(f.bob);
  const push=(d,payload)=>c.post(f.origin,'/api/scanner/videos',{...payload,id:d.id},d.token,{allowHttp:true});
  const id='aB12Cd34Ef5';
  const cfg=settings({minViews:10,minDays:0,maxDays:40,minDurationSeconds:60});
  const input={id,title:'Gia đình',published:new Date(Date.now()-3600000).toISOString(),views:20};
  const checked=evaluate(input,topicsFrom('[family]\ngia đình'),cfg,{duration:60,formats:[
    {language:'vi',width:1920,height:1080,acodec:'aac',vcodec:'h264',url:'fixture'}],subtitles:{vi:[{url:'fixture'}]}});
  assert.equal(checked.verdict,'pass');
  const payload={...checked.payload,submission_id:randomUUID(),content_hash:{algorithm:'sha256',value:c.hash('media bytes'),verified:true}};
  try {
    const pair=await Promise.all([push(first,payload),push(second,{...payload,video_url:'https://youtu.be/'+id})]);
    assert.deepEqual(pair.map(r=>r.status).sort(),['accepted','duplicate']);
    const record_id=pair[0].record_id;
    assert.equal(pair[1].record_id,record_id);
    for (const [index,d] of [first,second].entries()) {
      assert.equal((await push(d,payload)).status,pair[index].status==='accepted'?'replayed':'duplicate');
    }
    function otherVideo(id) {
      return {...payload,submission_id:randomUUID(),video_id:id,video_url:'https://youtu.be/'+id};
    }
    const alias=otherVideo('abcdef12345');
    assert.equal((await push(second,alias)).reason,'same_sha256');
    assert.equal((await push(second,{...alias,submission_id:randomUUID(),content_hash:undefined})).record_id,record_id);
    const similar={...otherVideo('abcdef12346'),content_hash:undefined};
    assert.equal((await push(first,similar)).status,'accepted');
    await assert.rejects(push(first,{...similar,title:'changed'}),/reused/);
    await assert.rejects(push(first,{...similar,video_url:'https://example.com'}),/YouTube/);
    await assert.rejects(push(first,{...similar,checks:{}}),/checks/);
    await assert.rejects(push({...first,token:second.token},payload),/credential/);
    assert.equal((await push(isolated,payload)).status,'accepted');
    const client=f.browser(), bob=f.browser();
    await client('/api/login',{email:'alice@example.test',password:'long-password-alice'});
    await bob('/api/login',{email:'bob@example.test',password:'long-password-bob'});
    const rows=(await client('/api/scanner/videos')).videos;
    const secondPage = await client('/api/scanner/videos?pageSize=1&page=1');
    assert.equal(secondPage.total, rows.length);
    assert.deepEqual(secondPage.videos, rows.slice(1,2));
    const tags = [first,second].map(d => '#Máy_' + d.id.slice(0,4));
    assert.deepEqual(rows.find(v => v.id === record_id).tags.sort(), [...new Set(tags)].sort());
    assert((await client('/api/scanner/videos?q=' + encodeURIComponent(tags[1]))).videos.some(v => v.id === record_id));
    assert.equal(rows.length,2); assert(rows.every(r=>!r.used && r.similar_title && !r.job_ids.length));
    assert.equal((await client('/api/scanner/videos?q=no-match')).total,0);
    assert.equal((await bob('/api/scanner/videos')).total,1);
    const manual = {...otherVideo('abcdef12347'), content_hash:undefined, manual_review:'pass', resolution:null,
      subtitle_languages:[], type_topic:'phim-moi', checks:{...payload.checks, keyword:{status:'reject',reason:'Không khớp'}}};
    const manualReply = await push(first,manual);
    assert.equal(manualReply.status,'accepted');
    const edit = {...manual, submission_id:randomUUID(), source_submission_id:manual.submission_id, topic_revision:2, type_topic:'gia-dinh'};
    assert.equal((await push(first,edit)).reason,'topic_updated');
    assert.equal((await push(first,edit)).status,'replayed');
    assert.equal((await push(first,{...edit,submission_id:randomUUID(),topic_revision:1,type_topic:'old'})).status,'accepted');
    assert.equal(f.store.get('video',manualReply.record_id).type_topic,'gia-dinh');
    assert.equal(f.store.get('video',manualReply.record_id).checks.keyword.status,'reject');
    assert.equal((await push(second,{...edit,submission_id:randomUUID(),type_topic:'other'})).status,'duplicate');
    assert.equal(f.store.get('video',manualReply.record_id).type_topic,'gia-dinh');
    await client('/api/scanner/videos/delete',{record_id:manualReply.record_id});
    const scenario={variables:{video_url:'',reels_url:'https://example.test/reels',thu_muc_tai:dir,ten_phim:'{{download_title}}',ten_file:'{{download_file_name}}'},
      steps:[{action:'downloadVideo',url:'{{video_url}}',directory:'{{thu_muc_tai}}'}, {action:'type',selector:'#title',text:'{{ten_phim}}'}]};
    const scenarios=createScenarioStore(dir); scenarios.save('target',scenario);
    c.atomicJson(path.join(dir,'remote.json'),{url:f.origin,device:{id:first.id},token:first.token,policy:{scenarios:['target'],profiles:['Default'],variables:{target:['video_url']}}});
    let scanning=false,running=false;
    const runId=randomUUID();
    const options={dataDir:dir,profiles:()=>[{name:'Default',directory:'Default'}],scenarios,allowHttp:true,
      workflows:{status:()=>({running,executionId:runId,scenario:'target',extensionConnected:true})},
      scanActivity:()=>({enabled:true,scanning})};
    remote=createRemoteClient(options);
    await remote.tick();
    const get=()=>f.store.get('device',first.id);
    assert.equal(get().activity.canAccept,true);
    running=scanning=true;
    remote.activityChanged();
    for (let n=0;n<60 && !get().activity.scanning;n++) await new Promise(r=>setTimeout(r,20));
    assert.equal(get().activity.active[0].id,runId);
    assert.equal(get().activity.canAccept,false);
    remote.close();
    const offline=get(); offline.lastSeen=Date.now()-46000; offline.leaseUntil=0; f.store.put('device',offline,offline.owner);
    assert.equal((await client('/api/devices')).devices.find(d=>d.id===first.id).online,false);
    running=scanning=false; remote=createRemoteClient(options); await remote.tick();
    assert.equal(get().activity.runningCount,0); assert.equal(get().activity.scanning,false);
    assert.equal((await client('/api/devices')).devices.find(d=>d.id===first.id).online,true);
    const target={record_id,device_id:first.id,scenario:'target'};
    const pasted=await client('/api/scanner/variables',target);
    await bob('/api/scanner/variables',target,404);
    assert.equal(pasted.variables.thu_muc_tai,dir);
    assert.equal(pasted.variables.video_url,'https://www.youtube.com/watch?v='+id);
    assert.equal(pasted.variables.reels_url,scenario.variables.reels_url);
    assert.equal(pasted.variables.ten_file,'{{download_file_name}}');
    assert.equal(scenarios.prepare(overrideVariables(scenario,pasted.variables)).steps[1].text,'{{download_title}}');
    const job = await client('/api/commands', {requestId:randomUUID(),deviceId:first.id,type:'run',profile:'Default',scenario:'target',
      scheduledAt:Date.now()+3600000, variables:{video_url:alias.video_url}});
    const linked = (await client('/api/scanner/videos')).videos.find(v=>v.id===record_id);
    assert.deepEqual(linked.job_ids,[job.command.id]);
    assert.equal(linked.used,false);
    await client('/api/commands', {requestId:randomUUID(),deviceId:first.id,type:'run',profile:'Default',scenario:'target',
      scheduledAt:Date.now()+3600000,variables:{video_url:pasted.variables.video_url}},409);
    assert.deepEqual(f.store.get('video',record_id).job_ids,[job.command.id], 'URL aliases cannot bypass a pending assignment');
    browser=await chromium.launch({channel:'chrome',headless:true});
    const ctx=await browser.newContext({permissions:['clipboard-read','clipboard-write']});
    const page=await ctx.newPage(); await page.goto(f.origin);
    await page.locator('[name=email]').fill('alice@example.test'); await page.locator('[name=password]').fill('long-password-alice');
    // Wait for the login response to establish the session before leaving this page.
    await page.locator('#login-form button').click();
    await page.locator('#account').waitFor({state:'visible'});
    await page.getByRole('link',{name:'Kho video'}).click();
    await page.getByText('Cài đặt giao việc tự động và hạn mức', {exact:true}).click();
    await page.getByLabel('Tự tạo và giao job từ kho video').check();
    await page.getByLabel('Chờ khi hết slot (giờ)').fill('2.5');
    await page.getByRole('button',{name:'Lưu cài đặt'}).click();
    await page.getByText('Đã lưu cài đặt giao job.').waitFor();
    await page.reload();
    await page.getByText('Cài đặt giao việc tự động và hạn mức', {exact:true}).click();
    await page.locator('#assignment:visible').waitFor();
    assert.equal(await page.locator('#autoEnabled').isChecked(),true);
    assert.equal(await page.locator('#retryHours').inputValue(),'2.5');
    await page.locator('#device').selectOption(first.id);
    await page.locator('#scenario').selectOption('target');
    async function filterToVideo(videoId) {
      const link = page.locator('a[href="https://www.youtube.com/watch?v='+videoId+'"]');
      const cards = page.locator('.video-card');
      const card = cards.filter({has:link});
      await page.locator('#query').fill(videoId);
      // The debounced search can leave the previous results visible, even when
      // both queries return exactly one card.
      await cards.filter({hasNot:link}).first().waitFor({state:'detached'});
      await card.waitFor();
      return card;
    }
    const originalCard = await filterToVideo(id);
    await originalCard.getByText('Tùy chọn',{exact:true}).click();
    await originalCard.getByRole('button',{name:'Copy biến scenario'}).click();
    await page.getByText('Đã sao chép.').waitFor();
    assert.deepEqual(JSON.parse(await page.evaluate(()=>navigator.clipboard.readText())),pasted);
    for (let i=0;i<11;i++) {
      const videoId=String(i).padStart(11,'0');
      await push(first,{...otherVideo(videoId),content_hash:undefined});
    }
    await page.locator('#query').fill('');
    await page.waitForFunction(()=>document.querySelectorAll('.video-card').length===12);
    await page.getByRole('button',{name:'Trang 2',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#next').disabled);
    assert.equal(await page.locator('.video-card').count(),1);
    await page.setViewportSize({width:360,height:800});
    await page.locator('#pageSize').selectOption('24');
    await page.waitForFunction(()=>document.querySelectorAll('.video-card').length===13);
    for (const [width, columns] of [[360,1],[760,1],[761,2],[1280,2]]) {
      await page.setViewportSize({width,height:800});
      const layout = await page.locator('#videos').evaluate(grid => ({
        columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        overflows:document.documentElement.scrollWidth > innerWidth
      }));
      assert.deepEqual(layout,{columns,overflows:false},'video grid at '+width+'px');
    }
    await page.setViewportSize({width:360,height:800});
    const selectAll=page.locator('#selectAll');
    assert.equal(await selectAll.isChecked(),false);
    assert.equal(await selectAll.evaluate(input=>input.indeterminate),false);
    assert.equal(await page.locator('#bulkMenu button').first().isDisabled(),true);
    await page.locator('.video-select').first().check();
    assert.equal(await selectAll.evaluate(input=>input.indeterminate),true);
    assert.match(await page.locator('#selectedCount').textContent(),/1 video/);
    await selectAll.check();
    assert.equal(await page.locator('.video-select:checked').count(),13);
    assert.equal(await selectAll.evaluate(input=>input.indeterminate),false);
    await selectAll.uncheck();
    assert.equal(await page.locator('.video-select:checked').count(),0);
    const bulkIds=(await client('/api/scanner/videos?pageSize=24')).videos.slice(0,2).map(video=>video.id);
    await page.locator('.video-select').nth(0).check();
    await page.locator('.video-select').nth(1).check();
    await page.locator('#bulkMenu summary').click();
    await page.locator('#bulkMenu [data-bulk="used"]').click();
    await page.locator('.toast-success').filter({hasText:'2 video'}).waitFor();
    const updated=(await client('/api/scanner/videos?pageSize=24')).videos.filter(video=>bulkIds.includes(video.id));
    assert(updated.every(video=>video.used));
    assert.equal(await selectAll.isChecked(),false);
    const originalRecord=f.store.get('video',record_id);
    const withoutMetrics={...originalRecord};
    delete withoutMetrics.published_at;
    delete withoutMetrics.view_count;
    f.store.put('video',withoutMetrics,f.alice.id);
    await page.locator('#refresh').click();
    await filterToVideo(id);
    assert.deepEqual(await originalCard.locator('.video-facts span').allTextContents(),['\u2014','\u2014']);
    f.store.put('video',originalRecord,f.alice.id);

    await bob('/api/scanner/videos/status',{record_id,used:true},404);
    await bob('/api/scanner/videos/delete',{record_id},404);
    await page.locator('#dailyLimit').fill('2');
    await page.locator('#saveLimit').click();
    await page.getByText('Đã lưu hạn mức.').waitFor();
    assert.equal((await client('/api/scanner/quotas')).quotas[0].limit,2);
    const manualCard = await filterToVideo('00000000000');
    await manualCard.getByText('Tùy chọn',{exact:true}).click();
    await manualCard.getByRole('button',{name:'Giao job cho máy đã chọn'}).click();
    await page.locator('.toast-success').filter({hasText:'Đã giao job'}).waitFor();
    const assignedId=(await client('/api/scanner/videos?q=00000000000')).videos[0].job_ids[0];
    assert.deepEqual(f.store.get('command',assignedId).payload.variables,{video_url:'https://www.youtube.com/watch?v=00000000000'});
    await filterToVideo(id);
    for (const label of ['Đánh dấu đã dùng','Đánh dấu chưa dùng']) {
      await originalCard.getByText('Tùy chọn',{exact:true}).click();
      await originalCard.getByRole('button',{name:label}).click();
      const nextLabel = label==='Đánh dấu đã dùng' ? 'Đánh dấu chưa dùng' : 'Đánh dấu đã dùng';
      await originalCard.getByRole('button',{name:nextLabel,includeHidden:true}).waitFor({state:'attached'});
      assert.equal((await client('/api/scanner/videos?q='+id)).videos[0].used,label==='Đánh dấu đã dùng');
    }
    await originalCard.getByText('Tùy chọn',{exact:true}).click();
    page.once('dialog',dialog=>dialog.dismiss());
    await originalCard.getByRole('button',{name:'Xóa video'}).click();
    assert.equal(await page.locator('.video-card').count(),1);
    page.once('dialog',dialog=>dialog.accept());
    await originalCard.getByRole('button',{name:'Xóa video'}).click();
    await page.getByText('Không có video khớp bộ lọc.').waitFor();
    assert.equal((await push(first,payload)).record_id,record_id);
    assert.equal((await push(first,{...payload,submission_id:randomUUID()})).status,'accepted');
    await page.goto(f.origin+'/devices');
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now()+1000));
    await page.evaluate(()=>toast.success('toast A'));
    await page.clock.runFor(1500);
    await page.evaluate(()=>toast.error('toast B'));
    await page.getByRole('link',{name:'Kho video'}).click();
    const notifications=page.locator('.toast').filter({hasText:/toast [AB]/});
    assert.deepEqual(await notifications.allTextContents(),['toast A','toast B']);
    await page.clock.runFor(3500);
    assert.deepEqual(await notifications.allTextContents(),['toast B']);
    await page.clock.runFor(1500);
    assert.equal(await notifications.count(),0);
    console.log('Video library: authenticated concurrency, replay, duplicate aliases, isolated owners, heartbeat/reconnect and scenario clipboard passed');
  } finally { remote?.close(); await browser?.close(); await f.close(); fs.rmSync(dir,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
