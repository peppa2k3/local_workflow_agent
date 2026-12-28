const path = require('node:path');
const c = require('../../../shared/remote-protocol');
const { clipTargets, isClip, isVideoName, listClips, prefix } = require('../../workflow/clip-library');
const { assignmentConfig, scenarioProfile } = require('../../workflow/scenario-store');
const { overrideVariables } = require('../../workflow/variables');
const { needsReview } = require('../../workflow/attempt-policy');

// Compute the receipt from the entire run, before the UI summary is truncated.
function videoReceipt(run) {
  const steps = run.steps || [];
  if (run.state !== 'succeeded' || !steps.length || steps.length !== run.total ||
      steps.some(s => s.state !== 'succeeded' || s.continued || s.verification === 'unverified')) return;
  const receipt = { runId: run.runId, total: steps.length };
  if (steps.every(s => ['wait', 'downloadVideo', 'splitVideo', 'openFolder'].includes(s.action)) &&
      steps.some(s => ['downloadVideo', 'splitVideo'].includes(s.action))) return { ...receipt, kind: 'local' };
  const published = steps.findLast(s => ['upload', 'click'].includes(s.action) &&
    s.stage === 'published' && s.verification === 'confirmed' && s.attemptId);
  if (!published) return;
  const upload = published.action === 'upload' ? published : steps[published.upload_step - 1];
  if (!upload?.website_confirmed || upload.upload?.state !== 'published' || !upload.asset_id) return;
  return { ...receipt, kind: 'published', number: published.number, attemptId: published.attemptId,
    assetId: upload.asset_id, publicationUrl: published.publicationUrl };
}

function createRemoteExecutor({ dataDir, workflows, scenarios, getPolicy, localTasks }) {
  const file = path.join(dataDir, 'remote-journal.json');
  const journal = c.readJson(file, {});
  const save = () => c.atomicJson(file, journal);
  function stepSummary(step) {
    const summary = { number: step.number, state: step.state, action: step.action, label: String(step.label || '').slice(0, 120) };
    const decision = step.decisions?.findLast(d => d.kind === 'stepError');
    if (decision) {
      const choice = decision.proceed === 'retry' ? (decision.recoveryMode === 'inspect' ? 'Đối soát' : 'Thử lại') : decision.proceed ? 'Sang bước kế tiếp' : 'Dừng';
      summary.recovery = String(decision.message).slice(0, 100) + ' · ' + choice + ' (' + decision.source + ')';
    }
    return summary;
  }
  function result(run) {
    const confirmation = run.state === 'running' && run.confirmation?.kind === 'download' ? run.confirmation : null;
    return { runId: run.runId, state: run.state, index: run.index, total: run.total, stoppedAtStep: run.stoppedAtStep,
      receipt: videoReceipt(run),
      needsReview: run.state !== 'running' && needsReview(run),
      steps: (run.steps || []).slice(0, 100).map(stepSummary),
      startedAt: run.startedAt, endedAt: run.endedAt,
      ...(confirmation && { confirmation: { id: confirmation.id, step: confirmation.step, name: confirmation.name, filePath: confirmation.filePath,
        expiresAt: confirmation.expiresAt, reused: confirmation.reused === true, duplicate: Boolean(confirmation.matches?.length) } }),
      message: run.confirmation?.kind === 'stepError' ? '' : run.paused && !confirmation ? 'Tạm dừng vì trùng dữ liệu. Xác nhận tại dashboard local để tiếp tục hoặc dừng.' : ['failed', 'interrupted'].includes(run.state) ? 'Workflow failed/interrupted. See local history for details.' : '' };
  }
  function update(record, value) {
    if (record.phase === 'started' && value.state !== 'running') record.phase = 'done';
    if (JSON.stringify(record.result) !== JSON.stringify(value)) { record.result = value; record.seq++; save(); }
  }
  async function execute(command, deviceId) {
    c.uuid(command.id);
    const existing = journal[command.id];
    if (existing) {
      if (existing.deviceId !== deviceId) c.fail('Command belongs to a different pairing');
      return; // Already received, including an ambiguous crash: never replay side effects.
    }
    const record = { id: command.id, deviceId, type: command.type, payload: command.payload, seq: 0, ack: 0, phase: 'starting', result: null };
    journal[record.id] = record; save(); // Must reach durable storage before calling the engine.
    try {
      if (!Number.isFinite(command.expires) || Date.now() > command.expires) c.fail('Command expired before execution');
      if (command.type === 'run') {
        const p = command.payload, policy = getPolicy();
        if (!policy.profiles.includes(p.profile) || (p.pool ? policy.allowScenarioPool !== true : !policy.scenarios.includes(p.scenario))) c.fail('Local policy no longer permits this command');
        if (p.pool && (p.scenario !== 'pool-' + c.uuid(p.pool.id) || !Number.isSafeInteger(p.pool.revision) || p.pool.revision < 1 ||
            !c.object(p.pool.document) || Buffer.byteLength(JSON.stringify(p.pool.document)) > 48000)) c.fail('Invalid pool scenario');
        const scenario = p.pool ? structuredClone(p.pool.document) : scenarios.load(p.scenario);
        if (p.pool) {
          // A shared document cannot choose a different machine's Chrome profile.
          scenario.profile = p.profile;
          scenarios.prepare(overrideVariables(scenario, p.variables));
        }
        if (!c.object(p.variables) || Object.entries(p.variables).some(([k, v]) => !(p.pool ? Object.hasOwn(scenario.variables || {}, k) : policy.variables[p.scenario]?.includes(k))
          || !Object.hasOwn(scenario.variables || {}, k) || !['string', 'number', 'boolean'].includes(typeof v))) c.fail('Variable override not allowed');
        if (command.assignmentScenarioId || command.assignmentTopic !== undefined) {
          const config = assignmentConfig(scenario);
          if ((command.assignmentScenarioId && command.assignmentScenarioId !== (scenario.scenario_id ?? p.scenario)) || (command.assignmentTopic !== undefined && !config.topics.includes(command.assignmentTopic)) || scenarioProfile(scenario, p.profile) !== p.profile ||
              (p.variables.thu_muc_tai !== undefined && p.variables.thu_muc_tai !== scenario.variables.thu_muc_tai) ||
              (p.variables.reels_url !== undefined && p.variables.reels_url !== scenario.variables.reels_url))
            c.fail('Local assignment configuration changed');
        }
        const clips = p.clips ?? {};
        if (!c.object(clips) || Object.keys(clips).length > 30) c.fail('Invalid clip selections');
        const clipVariables = Object.keys(p.variables).filter(name => isClip(p.variables[name]));
        if (Object.keys(clips).length || clipVariables.length) {
          if (!policy.clipScenarios?.includes(p.scenario)) c.fail('Local policy does not permit clip selection');
          const targets = clipTargets(scenario), effective = clipTargets(overrideVariables(scenario, p.variables));
          for (const name of clipVariables) {
            const matching = targets.filter(target => target.variable === name);
            if (new Set(matching.map(target => target.directory)).size !== 1 ||
              matching.some(target => !effective.some(item => item.id === target.id))) c.fail('Clip variable has no matching storage folder');
          }
          for (const [id, name] of Object.entries(clips)) {
            const target = effective.find(target => target.id === id && targets.some(saved => saved.id === id));
            if (!target || !isVideoName(name)) c.fail('Clip target changed or selection is invalid');
            scenario.steps[target.index][target.action === 'downloadVideo' ? 'url' : 'filePath'] = prefix + name;
          }
        }
        const run = workflows.start(p.profile, scenario, '', p.scenario, p.variables, undefined, record.id, true);
        record.phase = 'started'; update(record, result(run));
      } else if (command.type === 'browseClips') {
        const { scenario, target, query } = command.payload, policy = getPolicy();
        if (!policy.scenarios.includes(scenario) || !policy.clipScenarios?.includes(scenario)) c.fail('Local policy does not permit clip browsing');
        const folder = clipTargets(scenarios.load(scenario)).find(item => item.id === target)?.directory;
        if (!folder || typeof query !== 'string' || query.length > 255) c.fail('Clip folder changed or search is invalid');
        const clips = await listClips(folder, query);
        record.phase = 'done'; update(record, { state: 'succeeded', clips });
      } else if (command.type === 'manageLocalTask' && localTasks) {
        localTasks.manage(command.payload, getPolicy());
        record.phase = 'done'; update(record, { state: 'succeeded' });
      } else if (command.type === 'stop') {
        const targetId = c.uuid(command.payload.runId), target = journal[targetId];
        if (target && target.deviceId !== deviceId) c.fail('Cannot stop a run from a different pairing');
        if (target?.type === 'run') {
          const run = workflows.stopRun(targetId); if (run) update(target, result(run));
        } else if (!target) {
          // Stop can arrive ahead of a lost run delivery. Record a cancellation tombstone.
          journal[targetId] = { id: targetId, deviceId, type: 'run', phase: 'cancelled', payload: {}, seq: 1, ack: 0, result: { state: 'cancelled', message: 'Cancelled before local delivery' } };
        }
        record.phase = 'done'; update(record, { state: 'succeeded' });
      } else c.fail('Unsupported command');
    } catch {
      const run = command.type === 'run' && workflows.getRun(record.id);
      record.phase = 'done'; update(record, run ? result(run) : { state: 'rejected', message: command.type === 'browseClips'
        ? 'Không đọc được thư mục clip. Kiểm tra thư mục và quyền chọn clip trên máy local.'
        : 'Local validation failed; inspect the local dashboard and policy.' });
    }
    save();
  }
  function reports(deviceId) {
    for (const record of Object.values(journal)) {
      if (record.deviceId !== deviceId) continue;
      if (record.phase === 'started' && record.result && record.result.state !== 'running') {
        record.phase = 'done';
        continue;
      }
      if (['starting', 'started'].includes(record.phase)) {
        const run = record.type === 'run' && workflows.getRun(record.id);
        if (run) update(record, result(run));
        else { record.phase = 'done'; update(record, { state: 'unknown', message: 'Agent restarted during acceptance; this command will not be replayed.' }); }
      }
    }
    const batch = []; let bytes = 0;
    for (const r of Object.values(journal)) if (r.deviceId === deviceId && r.seq > r.ack) {
      const item = { id: r.id, seq: r.seq, result: r.result }, length = Buffer.byteLength(JSON.stringify(item));
      if (batch.length === 20 || bytes + length > 60000) break;
      batch.push(item); bytes += length;
    }
    return batch;
  }
  function acknowledge(ack) {
    let changed = false;
    for (const item of ack || []) {
      const r = journal[item.id];
      if (!r || !Number.isSafeInteger(item.seq) || item.seq > r.seq || item.seq <= r.ack) continue;
      r.ack = item.seq;
      // Keep the UUID tombstone for deduplication even after dropping large payloads.
      if (r.ack === r.seq && r.phase === 'done') {
        r.payload = {};
        r.result = { state: r.result.state };
      }
      changed = true;
    }
    if (changed) save();
  }
  function confirmDownloads(decisions, deviceId) {
    for (const { runId, id, proceed } of decisions || []) {
      const record = journal[runId];
      if (record?.deviceId !== deviceId || record.type !== 'run' || record.phase !== 'started') continue;
      const run = workflows.getRun(runId);
      if (run?.state !== 'running' || run.confirmation?.kind !== 'download' || run.confirmation.id !== id) continue;
      workflows.resolveConfirmation(record.payload.profile, runId, id, proceed, 'remote');
    }
  }
  function stopOwned(deviceId, policy) {
    for (const r of Object.values(journal)) if (r.deviceId === deviceId && r.type === 'run' && r.phase === 'started'
      && (!policy || !policy.profiles.includes(r.payload.profile) || (r.payload.pool ? policy.allowScenarioPool !== true : !policy.scenarios.includes(r.payload.scenario)))) {
      const run = workflows.stopRun(r.id); if (run) update(r, result(run));
    }
  }
  return { execute, reports, acknowledge, confirmDownloads, stopOwned };
}
module.exports = { createRemoteExecutor, videoReceipt };
