const fs = require('node:fs');
const path = require('node:path');

function createV6({ database, workflows, readBody, dashboardAuthorized, port, dashboardPath }) {
  if (process.env.LOCAL_AGENT_V6 !== '1') return null;
  const id = process.env.LOCAL_AGENT_V6_EXTENSION_ID;
  if (!/^[a-p]{32}$/.test(id || '')) throw Error('Set LOCAL_AGENT_V6_EXTENSION_ID to the installed Chrome extension ID.');
  const extension = 'chrome-extension://' + id;
  const origins = (process.env.LOCAL_AGENT_V6_ORIGINS || '').split(',').map(value => value.trim());
  const { Mv3Host, validateMv3 } = require('@local-workflow/mv3-adapter');
  const host = new Mv3Host({ database, origins, visual: process.env.LOCAL_AGENT_V6_VISION === '1', isBusy(profile) {
    const session = workflows.session(profile);
    return session.running || session.picker.active;
  } });

  function poll(origin, session, body) {
    if (origin !== extension || body.engineV6 !== 1 || body.stepProtocol !== 2 || session.running || session.picker.active) return;
    return host.transport.poll(body);
  }

  async function handle(request, response, route, json, dashboardToken) {
    const { origin } = request.headers;
    if (request.method === 'GET' && (route === '/v6/editor.js' || route === '/v6/editor.css')) {
      const js = route.endsWith('.js');
      response.writeHead(200, { 'Content-Type': (js ? 'text/javascript' : 'text/css') + '; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(fs.readFileSync(path.join(path.dirname(dashboardPath), js ? 'v6-editor.js' : 'v6-editor.css')));
      return;
    }
    if (route === '/v6' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'" });
      response.end(fs.readFileSync(path.join(path.dirname(dashboardPath), 'v6.html'), 'utf8')
        .replaceAll('__LOCAL_AGENT_DASHBOARD_TOKEN__', dashboardToken));
      return;
    }
    if (request.method !== 'POST') return json(405, { error: 'POST required' });
    if (route === '/v6/claim' || route === '/v6/result') {
      if (origin !== extension) return json(403, { error: 'Extension mismatch' });
      const ok = host.transport.receive(route === '/v6/claim' ? 'claim' : 'result', await readBody(request));
      return json(ok ? 200 : 409, { ok });
    }
    if (!dashboardAuthorized(request) || (origin && origin !== 'http://127.0.0.1:' + port)) {
      return json(403, { error: 'Local dashboard approval required' });
    }
    const input = await readBody(request);
    if (!input || typeof input.profile !== 'string') return json(400, { error: 'Profile required' });
    workflows.session(input.profile);
    if (route === '/api/v6/status') return json(200, { ...host.status(input.profile), origins: host.origins });
    if (route === '/api/v6/validate') {
      const plan = validateMv3(input.workflow);
      return json(200, plan.ok ? { ok: true } : plan);
    }
    if (route === '/api/v6/record-start') return json(200, await host.beginRecording(input));
    if (route === '/api/v6/record-stop') return json(200, await host.endRecording(input));
    if (route === '/api/v6/recover') return json(200, host.recover(input));
    if (route === '/api/v6/prepare') return json(200, await host.prepare(input));
    if (route === '/api/v6/start') return json(202, host.start(input));
    if (route === '/api/v6/stop') return json(202, host.stop(input));
    return json(404, { error: 'Unknown v6 route' });
  }
  return { poll, handle, active: profile => host.active(profile), close: () => host.close() };
}
module.exports = { createV6 };
