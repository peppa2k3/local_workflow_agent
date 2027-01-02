const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { monitorEventLoopDelay } = require('perf_hooks');
const { randomBytes, timingSafeEqual } = require('crypto');
const { port, dataDir, scenariosDir, dashboardPath, chromePath, profile, userDataDir } = require('./config');
const { createScenarioStore, scenarioProfile } = require('./workflow/scenario-store');
const { chooseFile } = require('./integrations/chrome/file-picker');
const { createProfileCache } = require('./integrations/chrome/profiles');
const { inspectVideo, downloadVideo } = require('./integrations/video/video-download');
const { needsReview } = require('./workflow/attempt-policy');
const { createWorkflows } = require('./workflow/workflows');
const { createAttemptJournal } = require('./workflow/attempt-journal');
const { createAutomationApi } = require('./http/automation-api');
const { createActivityStore } = require('./storage/activity-store');
const { createCachedDownloader } = require('./storage/download-cache');
const { createMongoSync } = require('./integrations/mongo/mongo-sync');
const { mongoSettings } = require('./env');
const { createContentApi } = require('./http/content-api');
const { createMediaGuard } = require('./workflow/media-guard');
const { createRemoteClient } = require('./integrations/remote/remote-client');
const { clipTargets, isClip, listClips } = require('./workflow/clip-library');
const daemon = process.argv[2] === '--daemon' || process.env.LOCAL_AGENT_DAEMON === '1';

const scenarios = createScenarioStore(scenariosDir);
const eventLoop = monitorEventLoopDelay({ resolution: 20 });
eventLoop.enable();
let previousCpu = process.cpuUsage(), previousCpuAt = process.hrtime.bigint();
let performance = { cpuPercent: 0, eventLoopP95Ms: 0, memoryMb: 0 };
let filePickerPending = false;
// Request handlers only read an in-memory snapshot; metadata I/O is asynchronous.
const profileCache = createProfileCache(userDataDir, profile);
const profiles = profileCache.get;
const activity = createActivityStore(dataDir);
const mongoSync = createMongoSync(activity, { settings: mongoSettings });
const content = createContentApi({ mongo: mongoSync, activity, readBody });
const mediaGuard = createMediaGuard({ activity, mongo: mongoSync });
const cachedDownloader = createCachedDownloader(activity, downloadVideo);
const database = path.join(dataDir, 'workflow.sqlite');
let v6;
const workflows = createWorkflows({ journal: createAttemptJournal(database), isV6Active: profile => v6?.active(profile), sharesConfirmations: (profile, scenario) => remote.sharesConfirmations(profile, scenario), onChange: () => remote.activityChanged(), scenarios, defaultProfile: profile, profiles, activity, mediaGuard, openProfile, prepareUpload: content.prepareUpload, async downloadVideo(step, signal, context) {
  if (isClip(step.url)) {
    const clip = await downloadVideo(step, signal);
    const file = await activity.registerFile(clip.filePath, { duration: clip.duration, tag: step.folderTag || 'automation', signal });
    return { ...clip, ...file };
  }
  let duplicate;
  const release = await mediaGuard.check(step, null, { signal, confirm: issue => { duplicate = issue; } });
  try {
    return await cachedDownloader(step, signal, {
      confirmDownload: details => context.confirm({
        ...duplicate, ...details, kind: 'download',
        message: details.reused ? 'Xác nhận dùng video đã lưu' : 'Xác nhận tải video'
      })
    });
  } finally { release(); }
}, openFolder(folderPath) {
  const folder = path.resolve(folderPath);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`Folder does not exist: ${folder}`);
  return launch('explorer.exe', [folder]);
} });
function openProfile(directory, ...urls) {
  return launch(chromePath, [`--user-data-dir=${userDataDir}`, `--profile-directory=${directory}`, ...urls]);
}
function launch(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    let chunks = [], size = 0, tooLarge = false;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > 100000) { tooLarge = true; chunks = []; reject(Object.assign(new Error('Request too large'), { status: 413 })); }
      if (!tooLarge) chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('Invalid JSON body')); }
    });
    request.on('error', reject);
  });
}
const { createNetworkRates } = require('./integrations/remote/network-rates');
const { createLocalTasks } = require('./integrations/remote/local-tasks');
const { createSchedules } = require('./workflow/schedules');
const { createSchedulePopups } = require('./integrations/chrome/schedule-popup');
const schedules = createSchedules({ dataDir, workflows, scenarios });
const schedulePopups = createSchedulePopups((task, proceed) => schedules.decide(task.id, proceed));
let scheduleTimer;
const automation = createAutomationApi({ workflows, scenarios, profiles, readBody });
const dashboardToken = randomBytes(32).toString('hex');
v6 = require('./http/v6').createV6({ database, workflows, readBody, dashboardAuthorized, port, dashboardPath });
const network = createNetworkRates();
const remote = createRemoteClient({ dataDir, scanActivity: () => scanner.activity(), localTasks: createLocalTasks({ schedules, workflows }), network,
  profiles, scenarios, workflows, performance: () => performance, allowHttp: process.env.LOCAL_AGENT_REMOTE_ALLOW_HTTP_LOOPBACK === '1' });
const { createScanner } = require('./scanner/scanner');
const scanner = createScanner({ directory: path.join(dataDir, 'scanner'), submit: remote.submitScanner, onChange: () => remote.activityChanged() });
function dashboardAuthorized(request) {
  const candidate = request.headers['x-local-agent-session'];
  return typeof candidate === 'string' && /^[a-f0-9]{64}$/.test(candidate)
    && timingSafeEqual(Buffer.from(candidate), Buffer.from(dashboardToken));
}

const server = http.createServer(async (request, response) => {
  const json = (code, data) => {
    response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(data));
  };
  let url;
  try { url = new URL(request.url, `http://127.0.0.1:${port}`); }
  catch { return json(400, { error: 'Invalid request URL' }); }
  const route = url.pathname;
  if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) return json(403, { error: 'Host not allowed' });
  const origin = request.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && !/^chrome-extension:\/\/[a-z]+$/.test(origin)) return json(403, { error: 'Origin not allowed' });
  if (request.method === 'GET' && ['/scanner.js', '/remote.js', '/remote.css', '/issues.js'].includes(route)) {
    response.writeHead(200, { 'Content-Type': route.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(fs.readFileSync(route.endsWith('.js') ? path.join(path.dirname(dashboardPath), route.slice(1)) : path.join(path.dirname(dashboardPath), 'remote.css'))); return;
  }
  if (request.method === 'GET' && ['/', '/scanner', '/scanner/', '/content', '/content/', '/remote', '/remote/'].includes(route)) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fs.readFileSync(route === '/' ? dashboardPath : path.join(path.dirname(dashboardPath), route.startsWith('/scanner') ? 'scanner.html' : route.startsWith('/remote') ? 'remote.html' : 'content.html'), 'utf8').replaceAll('__LOCAL_AGENT_DASHBOARD_TOKEN__', dashboardToken)
      .replace('<!--V6_LINK-->', v6 ? '<a href="/v6">Engine v6</a>' : ''));
    return;
  }
  try {
    if (route === '/v6' || route.startsWith('/api/v6/') || route.startsWith('/v6/')) {
      if (!v6) return json(404, { error: 'Engine v6 disabled' });
      return await v6.handle(request, response, route, json, dashboardToken);
    }
    if (route.startsWith('/api/scanner/')) {
      if (!dashboardAuthorized(request) || (origin && origin !== `http://127.0.0.1:${port}`)) return json(403, { error: 'Local dashboard approval required' });
      if (route === '/api/scanner/settings') {
        if (request.method === 'GET') return json(200, scanner.editor());
        if (request.method === 'POST') {
          const { part, value } = await readBody(request);
          scanner.saveSettings(part, value);
          return json(200, { ok: true });
        }
      }
      if (request.method === 'POST' && route === '/api/scanner/results') {
        const { ids, operation, topic } = await readBody(request);
        const changed = scanner.manageResults(ids, operation, topic);
        return json(200, { changed, rows: scanner.status().rows });
      }
      if (route === '/api/scanner/export' && request.method === 'GET') return json(200, scanner.exportVideos());
      if (route === '/api/scanner/status' && request.method === 'GET') return json(200, scanner.status());
      if (route === '/api/scanner/quota/reset' && request.method === 'POST') return json(200, scanner.resetQuota());
      if (request.method === 'POST' && route === '/api/scanner/toggle') {
        scanner.toggle((await readBody(request)).enabled);
        return json(200, { ok: true });
      }
      if (request.method === 'POST' && route === '/api/scanner/download') {
        return json(200, { file: await scanner.download((await readBody(request)).video_id) });
      }
      return json(404, { error: 'Unknown scanner route' });
    }
    if (route.startsWith('/api/remote/')) {
      if (!dashboardAuthorized(request) || (origin && origin !== `http://127.0.0.1:${port}`)) return json(403, { error: 'Local dashboard approval required' });
      if (request.method === 'GET' && route === '/api/remote/status') return json(200, remote.status());
      if (request.method === 'POST') return json(200, await remote.action(route.slice('/api/remote/'.length), await readBody(request), response));
      return json(405, { error: 'Method not allowed' });
    }
    if (route.startsWith('/api/v1/')) return await automation.handle(request, url, json);
    if (route.startsWith('/api/')) {
      const origin = request.headers.origin;
      // Chrome may omit Origin on extension GETs. Options uses a read-only POST
      // for discovery so the browser supplies its extension origin explicitly.
      const profileDiscovery = route === '/api/profiles' && ['GET', 'POST'].includes(request.method);
      const extensionRead = profileDiscovery && /^chrome-extension:\/\/[a-z]+$/.test(origin || '');
      if (origin && origin !== `http://127.0.0.1:${port}` && !extensionRead) throw new Error('Origin not allowed');
      if (automation.enabled && !extensionRead && !dashboardAuthorized(request) && !automation.authorized(request)) return json(401, { error: 'Valid Bearer token or dashboard session required' });
      if (route.startsWith('/api/content/')) return await content.handle(request, url, json);
      if (route.startsWith('/api/schedules') && request.method === 'POST') {
        if (!dashboardAuthorized(request)) return json(403, { error: 'Local dashboard approval required' });
        const body = await readBody(request);
        if (route === '/api/schedules') return json(201, schedules.create({ ...body, profile: body.profile || profile }));
        if (route === '/api/schedules/time') {
          schedules.reschedule(body.id, body.scheduledAt);
          return json(200, { ok: true });
        }
        if (route === '/api/schedules/decision') {
          schedules.decide(body.id, body.proceed);
          return json(200, { ok: true });
        }
      }
      const selected = url.searchParams.get('profile') || profile;
      if (request.method === 'GET' && route === '/api/issues') return json(200, { profiles: profiles().map(p => workflows.status(p.directory)), storage: activity.syncStatus() });
      if (request.method === 'POST' && route === '/api/confirm') {
        if (!dashboardAuthorized(request)) return json(403, { error: 'Local dashboard approval required' });
        const body = await readBody(request);
        return json(200, workflows.resolveConfirmation(body.profile, body.executionId, body.id, body.proceed));
      }
      if (request.method === 'GET' && route === '/api/status') return json(200, workflows.status(selected));
      if (request.method === 'GET' && route === '/api/history') return json(200, { runs: workflows.listRuns(selected).map(run => ({ ...run, needsReview: needsReview(run) })), storage: activity.syncStatus() });
      const historyMatch = route.match(/^\/api\/history\/([0-9a-f-]{36})$/);
      if (request.method === 'GET' && historyMatch) {
        const run = workflows.getRun(historyMatch[1]);
        return json(run ? 200 : 404, run || { error: 'Run not found' });
      }
      if (profileDiscovery) {
        return json(200, { ...(dashboardAuthorized(request) && { schedules: schedules.list() }), defaultProfile: profile, automationEnabled: automation.enabled, storage: activity.syncStatus(), capabilities: ['remote-control-v1', 'shared-content-v1', 'activity-history-v1', 'download-cache-v1', 'automation-api-v1', 'variables-v1', 'video-download-v1', 'split-video-v1', 'video-quality-best-v1', 'download-references-v1', 'scenario-management-v1', 'scenario-rename-v1'], performance, profiles: profiles().map(item => ({ ...item, ...workflows.status(item.directory) })) });
      }
      if (request.method === 'POST' && route === '/api/profiles/open') {
        const body = await readBody(request);
        workflows.session(body.profile);
        await openProfile(body.profile, `http://127.0.0.1:${port}`);
        return json(200, { ok: true });
      }
      if (request.method === 'GET' && route === '/api/pick/status') return json(200, workflows.session(selected).picker);
      if (request.method === 'POST' && route === '/api/clips') {
        if (!dashboardAuthorized(request)) return json(403, { error: 'Local dashboard session required' });
        const { scenario, index, variable, query = '' } = await readBody(request);
        if (!Array.isArray(scenario?.steps) || !(Number.isInteger(index) || typeof variable === 'string') || typeof query !== 'string' || query.length > 255) throw new Error('Invalid clip request');
        const targets = clipTargets(scenario).filter(target => variable ? target.variable === variable : target.index === index);
        if (new Set(targets.map(target => target.directory)).size > 1) throw new Error('Biến này dùng nhiều thư mục lưu trữ. Chọn clip riêng tại từng bước.');
        const [target] = targets;
        if (!target) throw new Error('Hãy cấu hình thư mục lưu trữ cho bước này.');
        return json(200, await listClips(target.directory, query));
      }
      if (request.method === 'POST' && route === '/api/choose-file') {
        if (filePickerPending) throw new Error('Hộp chọn file đang mở. Chọn file hoặc Hủy trong cửa sổ đó.');
        const body = await readBody(request);
        if (filePickerPending) throw new Error('Hộp chọn file đang mở');
        filePickerPending = true;
        try { return json(200, { filePath: await chooseFile(body.initialDirectory || '') }); }
        finally { filePickerPending = false; }
      }
      if (request.method === 'POST' && route === '/api/pick/start') {
        const body = await readBody(request);
        const s = workflows.session(body.profile);
        if (s.running || v6?.active(s.profile)) throw new Error('Stop this profile before picking an element');
        if (!workflows.status(s.profile).extensionConnected) throw new Error('Extension chưa kết nối profile này');
        s.picker = { id: s.picker.id + 1, active: true, result: null };
        return json(200, s.picker);
      }
      if (request.method === 'GET' && route === '/api/scenarios') return json(200, { names: scenarios.list() });
      const renameMatch = route.match(/^\/api\/scenarios\/([^/]+)\/rename$/);
      if (renameMatch && request.method === 'POST') {
        const source = renameMatch[1];
        const { name } = await readBody(request);
        if (workflows.usesScenario(source)) throw new Error('Dừng lượt chạy dùng kịch bản này trước khi đổi tên.');
        scenarios.rename(source, name, schedules.renameScenario);
        return json(200, { name });
      }
      const cloneMatch = route.match(/^\/api\/scenarios\/([^/]+)\/clone$/);
      if (cloneMatch && request.method === 'POST') {
        const body = await readBody(request);
        return json(200, { name: body.name, scenario: scenarios.clone(cloneMatch[1], body.name) });
      }
      const match = route.match(/^\/api\/scenarios\/([^/]+)$/);
      if (match && request.method === 'GET') return json(200, scenarios.load(match[1]));
      if (match && request.method === 'DELETE') {
        if (workflows.usesScenario(match[1])) throw new Error('Stop workflows using this scenario before deleting it');
        scenarios.remove(match[1]);
        return json(200, { ok: true });
      }
      if (match && request.method === 'PUT') {
        scenarios.save(match[1], await readBody(request));
        return json(200, { ok: true });
      }
      if (request.method === 'POST' && route === '/api/video/inspect') {
        const body = await readBody(request);
        return json(200, await inspectVideo(body.url));
      }
      if (request.method === 'POST' && route === '/api/history/rerun') {
        const { runId } = await readBody(request);
        const previous = activity.readRun(runId);
        if (!previous || previous.running) throw new Error('Lượt chạy chưa kết thúc hoặc không tồn tại.');
        if (needsReview(previous)) throw Error('Có thao tác đã đăng hoặc chưa xác minh. Kiểm tra trang trước khi tạo lượt chạy mới.');
        const saved = activity.readReplay(runId);
        const scenario = saved?.scenario || scenarios.load(previous.scenario);
        return json(200, workflows.start(previous.profile, scenario, saved?.uploadPath, previous.scenario, saved?.variables, saved?.timeoutMs));
      }
      if (request.method === 'POST' && route === '/api/run') {
        const body = await readBody(request);
        const scenario = scenarios.load(body.name);
        const run = workflows.start(scenarioProfile(scenario, body.profile || profile), scenario, body.uploadPath || '', body.name, body.variables);
        return json(200, { ok: true, ...run });
      }
      if (request.method === 'POST' && route === '/api/stop') {
        const body = await readBody(request);
        workflows.stop(body.profile || profile);
        return json(200, { ok: true });
      }
      return json(404, { error: 'Not found' });
    }
    if (request.method !== 'POST' || !['/next', '/attempt/prepare', '/result', '/state', '/pick/next', '/pick/result'].includes(route)) {
      return json(404, { error: 'Not found' });
    }
    const body = await readBody(request);
    const s = workflows.connect(body);
    if (route === '/next') {
      const command = v6?.poll(origin, s, body);
      if (command) return json(200, { v6: command });
      return json(200, workflows.next(s, body.stepProtocol, body.workerId, body.bridgeVersion));
    }
    if (route === '/state' && v6?.active(s.profile)) return json(200, { running: true, engine: 6, ok: true });
    if (route === '/attempt/prepare') workflows.prepareAttempt(s, body);
    if (route === '/result') workflows.result(s, body);
    if (route === '/pick/next') return json(200, s.picker);
    if (route === '/pick/result' && s.picker.active && body.id === s.picker.id) {
      s.picker.active = false; s.picker.result = body.locator || null;
    }
    return json(200, { running: s.running, runId: s.runId, attemptId: s.inFlight ? s.stepToken : null, ok: true });
  } catch (error) {
    return json(error.status || 400, { error: String(error.message || error) });
  }
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
const expiry = setInterval(workflows.expire, 1000);
expiry.unref();
const performanceTimer = setInterval(() => {
  const now = process.hrtime.bigint(), cpu = process.cpuUsage();
  performance = {
    cpuPercent: Math.round(((cpu.user - previousCpu.user) + (cpu.system - previousCpu.system)) / (Number(now - previousCpuAt) / 1000) * 1000) / 10,
    eventLoopP95Ms: Math.round(eventLoop.percentile(95) / 1e5) / 10,
    memoryMb: Math.round(process.memoryUsage().rss / 1048576 * 10) / 10
  };
  previousCpu = cpu; previousCpuAt = now; eventLoop.reset();
}, 2000);
performanceTimer.unref();
profileCache.ready.then(() => { if (closing) return; server.listen(port, '127.0.0.1', () => {
  scanner.start();
  scheduleTimer = setInterval(() => {
    try {
      schedules.tick();
      schedulePopups.sync(schedules.list().filter(task => task.state === 'confirming'));
    } catch (error) { console.error('Schedule:', error.message); }
  }, 500);
  console.log(`Local agent ready. Default Chrome profile: ${profile}.`);
  console.log(`Dashboard: http://127.0.0.1:${port}`);
  console.log(`Content manager: http://127.0.0.1:${port}/content`);
  console.log(`MongoDB ${activity.syncStatus().database}: ${activity.syncStatus().enabled ? 'configured; connection status in Content manager' : 'set MONGODB_URI in .env to connect'}`);
  console.log(daemon ? 'Daemon mode: stdin EOF does not stop the agent.' : 'Commands: run <scenario.json> [--profile "Profile 1"] [--upload "path"] | stop [profile] | status | exit');
  terminal?.prompt();
}); });
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Exit the previous local agent, then run this version again.` : error);
  process.exitCode = 1; void shutdown();
});
const terminal = daemon ? null : readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'agent> ' });
terminal?.on('line', line => {
  const command = line.trim();
  try {
    if (command.startsWith('run ')) {
      const tokens = command.slice(4).match(/"[^"]*"|\S+/g)?.map(value => value.replace(/^"|"$/g, '')) || [];
      const [file, ...flags] = tokens;
      let selected = profile, uploadPath = '';
      for (let i = 0; i < flags.length; i += 2) {
        if (!flags[i + 1] || !['--profile', '--upload'].includes(flags[i])) throw new Error('Use --profile "Profile 1" or --upload "path"');
        if (flags[i] === '--profile') selected = flags[i + 1]; else uploadPath = flags[i + 1];
      }
      workflows.start(selected, JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')), uploadPath);
    } else if (command === 'stop' || command.startsWith('stop ')) workflows.stop(command.slice(5).trim().replace(/^"|"$/g, '') || profile);
    else if (command === 'status') console.log(JSON.stringify(profiles().map(item => workflows.status(item.directory)), null, 2));
    else if (command === 'exit') { terminal.close(); return; }
    else console.log('Commands: run <scenario.json> [--profile "Profile 1"] [--upload "path"] | stop [profile] | status | exit');
  } catch (error) { console.error(error.message); }
  terminal.prompt();
});
let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  clearInterval(scheduleTimer); schedulePopups.sync([]);
  v6?.close(); remote.close(); terminal?.close(); clearInterval(expiry); clearInterval(performanceTimer); eventLoop.disable();
  profiles().forEach(item => workflows.stop(item.directory));
  server.close(); server.closeIdleConnections();
  const timeout = setTimeout(() => process.exit(process.exitCode || 0), 15000); timeout.unref();
  await Promise.all([scanner.close(), mongoSync.close()]);
}
terminal?.on('close', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
