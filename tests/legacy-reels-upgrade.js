const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { upgradeLegacyReels } = require('../local-workflow-agent/src/workflow/upgrade-reels');
const blueprints = require('../local-workflow-agent/src/workflow/reels-blueprints');
const { validatePublication } = require('../local-workflow-agent/src/workflow/attempt-policy');
const { createScenarioStore } = require('../local-workflow-agent/src/workflow/scenario-store');
const src = path.join(__dirname, '..', 'local-workflow-agent', 'scenarios');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-reels-'));
try {
  for (const kind of ['direct', 'indirect']) {
    const canonical = JSON.parse(fs.readFileSync(path.join(src, 'downup-1-' + kind + '.json')));
    assert.deepEqual(blueprints[kind], canonical.steps, 'canonical migrated steps must match the checked fixture');
    assert.equal(upgradeLegacyReels(canonical), canonical);
    const name = kind === 'direct' ? 'downup-giangloi' : 'downup-khoahocgia';
    const legacy = JSON.parse(fs.readFileSync(path.join(src, name + '.json')));
    const before = structuredClone(legacy);
    assert.throws(() => validatePublication(legacy.steps), /điều kiện xác nhận/);
    const upgraded = upgradeLegacyReels(legacy);
    assert.deepEqual(legacy, before, 'never overwrite original scenario');
    assert.deepEqual({...upgraded, steps: []}, {...legacy, steps: []}, 'preserve variables, destinations and assignment metadata');
    assert.doesNotThrow(() => validatePublication(upgraded.steps));
    const publish = upgraded.steps.find(s => s.sideEffect === 'publish');
    assert.equal(publish.completion.stage, 'published');
    assert.equal(publish.completion.reelLink, true);
    assert.equal(upgraded.steps[publish.uploadStep - 1].action, 'upload');
    assert.equal(upgraded.steps[publish.uploadStep - 1].locator, legacy.steps.find(s => s.action === 'upload').locator);
    assert.equal(upgraded.steps.at(-1).action, 'closeTab');
    if (kind === 'indirect') assert.equal(upgraded.steps[2].completion.locator, upgraded.steps[3].locator);
    assert.equal(upgradeLegacyReels(upgraded), upgraded, 'already validated documents are unchanged');
    const custom = structuredClone(legacy);
    custom.steps.findLast(s => s.action === 'click').locator = 'Publish';
    assert.equal(upgradeLegacyReels(custom), custom, 'unknown flow is not guessed');
    const skip = structuredClone(legacy); skip.steps[0].onError = 'continue';
    assert.equal(upgradeLegacyReels(skip), skip, 'explicit policy is not silently changed');
    const runtime = structuredClone(legacy);
    Object.assign(runtime.variables, { video_url: 'https://example.test/video', thu_muc_tai: tmp, reels_url: 'https://example.test/fixture' });
    const prepared = createScenarioStore(tmp).prepare(runtime);
    assert.equal(prepared.steps.find(s => s.action === 'openUrl').url, 'https://example.test/fixture');
    assert.doesNotThrow(() => validatePublication(prepared.steps));
  }
  console.log('Legacy Reels direct and indirect: safe in-memory migration, unchanged metadata, known aliases, unknown flows rejected.');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
