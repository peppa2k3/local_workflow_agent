const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { createWorkflows } = require('../local-workflow-agent/src/workflow/workflows');
const { createScenarioStore } = require('../local-workflow-agent/src/workflow/scenario-store');
const { binary, run } = require('../local-workflow-agent/src/integrations/video/video-download');
const { planCuts, validateSplit, splitVideo } = require('../local-workflow-agent/src/integrations/video/split-video');

(async () => {
  const duration = { mode: 'byDuration', duration: '02:00:00' };
  assert.deepEqual(planCuts(duration, 14400), [7200]);
  assert.deepEqual(planCuts(duration, 15000), [7200, 14400]);
  assert.deepEqual(planCuts({ count: 2 }, 15000), [7500]);
  assert.deepEqual(planCuts(duration, 10), []);
  const ffmpeg = binary('ffmpeg', 'FFMPEG_PATH');
  try { await run(ffmpeg, ['-version']); }
  catch (error) {
    if (!process.env.FFMPEG_PATH && error.message.includes('ENOENT')) return console.log('Split plan passed; install FFmpeg to run media fixtures');
    throw error;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'Tách clip '));
  try {
    const filePath = path.join(dir, 'tập mẫu.mp4');
    const step = { action: 'splitVideo', filePath, count: 3, cutPoints: '00:00:01,00:00:03' };
    assert.throws(() => validateSplit({ ...step, cutPoints: '00:00:01' }), /N-1/);
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=500', '-t', '4', '-c:v', 'libx264', '-g', '50', '-c:a', 'aac', filePath]);
    const workflows = createWorkflows({ scenarios: createScenarioStore(dir), profiles: () => ['a', 'b'].map(directory => ({ directory })),
      downloadVideo: async download => {
        assert.equal(download.action, 'downloadVideo');
        return { filePath, verified: true, name: path.basename(filePath) };
      } });
    async function execute(profile, steps) {
      const { runId } = workflows.start(profile, { steps });
      for (let i = 0; i < 1000; i++) {
        const status = workflows.getRun(runId);
        if (status.confirmation?.kind === 'stepError') return workflows.stopRun(runId);
        if (!status.running) return status;
        await sleep(40);
      }
      throw Error('split fixture timeout');
    }
    const remote = { ...step, filePath: undefined, url: 'https://youtu.be/fixture', directory: dir };
    const [a, b] = await Promise.all([execute('a', [remote, { action: 'splitVideo', filePath: '{{split_part_2_path}}', count: 1 }]), execute('b', [step])]);
    for (const state of [a, b]) {
      assert.equal(state.state, 'succeeded', state.error);
      const parts = state.steps[0].result.parts;
      assert.deepEqual(parts.map(p => path.basename(p.path)), [1, 2, 3].map(i => 'tập mẫu_part' + i + '.mp4'));
      for (const [i, p] of parts.entries()) {
        assert.ok(Math.abs(p.durationSeconds - [1, 2, 1][i]) < 0.15);
        assert.equal((await fs.stat(p.path)).size, p.sizeBytes);
      }
    }
    assert.notEqual(a.steps[0].result.parts[0].path, b.steps[0].result.parts[0].path);
    assert.equal(a.steps[1].result.sourcePath, a.steps[0].result.parts[1].path);
    const failed = await execute('a', [{ ...step, cutMode: 'fast' }]);
    assert.match(failed.error, /accurate cut mode/);
    assert.equal((await fs.readdir(dir)).some(n => n.startsWith('.split-')), false);
    const controller = new AbortController();
    await assert.rejects(splitVideo(step, filePath, controller.signal, progress => {
      if (progress.verifiedParts === 1) controller.abort();
    }), /cancelled|abort/i);
    assert.equal((await fs.readdir(dir)).some(n => n.startsWith('.split-')), false);
    const invalid = await execute('a', [{ ...step, filePath: path.join(dir, 'missing.mp4') }]);
    assert.equal(invalid.state, 'failed');
    const stale = path.join(dir, '.split-1999999999-12345678-1234-1234-1234-123456789012');
    await fs.mkdir(stale);
    await fs.writeFile(path.join(stale, 'part1.mp4'), 'partial');
    const silent = path.join(dir, 'silent.mp4');
    await run(ffmpeg, ['-v', 'error', '-i', filePath, '-an', '-c:v', 'copy', silent]);
    const copied = await execute('a', [{ ...duration, action: 'splitVideo', filePath: silent, cutMode: 'fast' }]);
    assert.equal(copied.state, 'succeeded', copied.error);
    assert.equal(copied.steps[0].result.parts.length, 1);
    await assert.rejects(fs.stat(stale), { code: 'ENOENT' });
    const fast = await execute('b', [{ ...step, count: 2, cutPoints: '', cutMode: 'fast' }]);
    assert.equal(fast.state, 'succeeded', fast.error);
    assert.equal(fast.steps[0].result.parts.length, 2);
    console.log('Split video workflow and FFmpeg fixtures passed');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
