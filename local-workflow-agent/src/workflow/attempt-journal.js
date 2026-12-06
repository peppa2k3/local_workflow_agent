const { DatabaseSync } = require('node:sqlite');

// Only a running browser attempt can be restored, and only for a read-only probe.
// In particular, never serialize controllers, locks or pending confirmations.
const snapshotKeys = ['profile', 'executionId', 'runId', 'clientId', 'workflow', 'steps', 'index',
  'currentStep', 'currentUrl', 'tabId', 'openedTabIds', 'runtime', 'download', 'uploadPath',
  'uploadFile', 'scenarioName', 'startedAt', 'stepStartedAt', 'runDeadline', 'remote', 'attempt'];

function createAttemptJournal(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS attempts (
      runId TEXT, stepId INTEGER, attemptId TEXT, state TEXT NOT NULL, detail TEXT NOT NULL,
      PRIMARY KEY(runId, stepId, attemptId));
    CREATE TABLE IF NOT EXISTS recovery (profile TEXT PRIMARY KEY, snapshot TEXT NOT NULL);`);
  const write = db.prepare(`INSERT INTO attempts VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(runId,stepId,attemptId) DO UPDATE SET state=excluded.state,detail=excluded.detail`);
  const checkpoint = db.prepare('INSERT OR REPLACE INTO recovery VALUES (?,?)');
  const clear = db.prepare('DELETE FROM recovery WHERE profile=?');
  function save(s) {
    const record = s.steps?.[s.index];
    const attempt = s.attempt;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (record && attempt) {
        const state = record.state === 'running' ? attempt.state : record.state;
        const step = s.currentStep || s.workflow.steps[s.index];
        const contract = {
          target: step.target ?? step.locator ?? step.selector ?? step.url ?? step.filePath ?? step.path,
          successCondition: step.successCondition ?? step.completion,
          timeoutMs: step.timeoutMs ?? null,
          sideEffect: step.sideEffect || (step.action === 'click' && step.completion?.stage === 'published' ? 'publish' : step.action)
        };
        write.run(s.runId, s.index, attempt.id, state, JSON.stringify({ executionId: s.executionId, attempt, contract, record }));
      }
      if (s.running && record?.state === 'running' && attempt?.managed && (s.inFlight || s.pendingMode)) {
        const snapshot = Object.fromEntries(snapshotKeys.map(key => [key, s[key]]));
        checkpoint.run(s.profile, JSON.stringify(snapshot));
      } else clear.run(s.profile);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { save, recover: () => db.prepare('SELECT snapshot FROM recovery').all().map(row => JSON.parse(row.snapshot)), close: () => db.close() };
}

module.exports = { createAttemptJournal };
