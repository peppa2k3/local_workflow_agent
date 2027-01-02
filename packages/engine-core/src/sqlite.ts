import { DatabaseSync } from 'node:sqlite';
import type { Attempt, FinalState, Journal, RecordState } from './ports.js';
import type { Run, Workflow } from './contracts.js';
import { digest, intentFingerprint } from './evidence.js';

/** Pending rows are durable replay fences. They do not expire on worker timeout. */
export class SqliteJournal implements Journal {
  readonly #db: DatabaseSync;

  constructor(filename: string) {
    this.#db = new DatabaseSync(filename);
    this.#db.exec(`
      PRAGMA busy_timeout=1000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS v6_intents (
        intentId TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS v6_attempts (
        intentId TEXT NOT NULL REFERENCES v6_intents(intentId),
        stepId TEXT NOT NULL, attemptId TEXT PRIMARY KEY NOT NULL,
        attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 2),
        profileHash TEXT NOT NULL, baselineReceipt TEXT,
        state TEXT NOT NULL CHECK (state IN ('prepared','succeeded','rejected','no_effect')),
        proofDigest TEXT, createdAt INTEGER NOT NULL, finishedAt INTEGER,
        UNIQUE(intentId, stepId, attempt)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS v6_pending_profile
        ON v6_attempts(profileHash) WHERE state = 'prepared';
      CREATE TABLE IF NOT EXISTS v6_recovery (
        profileHash TEXT PRIMARY KEY NOT NULL,
        attemptId TEXT NOT NULL REFERENCES v6_attempts(attemptId),
        originHash TEXT NOT NULL, tabId INTEGER NOT NULL, frameId INTEGER NOT NULL,
        plan TEXT NOT NULL, planHash TEXT NOT NULL, nextStepId TEXT
      );
      CREATE TRIGGER IF NOT EXISTS v6_close_recovery AFTER UPDATE OF state ON v6_attempts
      WHEN NEW.state <> 'prepared'
      BEGIN
        DELETE FROM v6_recovery WHERE attemptId = NEW.attemptId
          AND (NEW.state <> 'succeeded' OR nextStepId IS NULL);
      END;
    `);
  }

  compatible(binding: Run, workflow: Workflow) {
    const row = this.#db.prepare('SELECT fingerprint FROM v6_intents WHERE intentId = ?').get(binding.intentId);
    return !row || row.fingerprint === intentFingerprint(binding.context, workflow);
  }

  // Only the local MV3 host opts into keeping the latest unfinished compiled plan.
  // The recovery row and the no-replay fence are written in the same transaction.
  withRecovery(binding: Run, workflow: Workflow): Journal {
    const { context } = binding;
    return {
      bind: (intentId, fingerprint) => this.bind(intentId, fingerprint),
      latest: (intentId, stepId) => this.latest(intentId, stepId),
      finish: (attemptId, state, proof) => this.finish(attemptId, state, proof),
      prepare: (record, profile) => {
        const index = workflow.steps.findIndex(step => step.stepId === record.stepId);
        if (profile !== context.profile || record.intentId !== binding.intentId || index < 0) return false;
        this.#db.exec('BEGIN IMMEDIATE');
        try {
          if (!this.compatible(binding, workflow) || !this.prepare(record, profile)) {
            this.#db.exec('ROLLBACK');
            return false;
          }
          this.#db.prepare(`
            INSERT OR REPLACE INTO v6_recovery
              (profileHash, attemptId, originHash, tabId, frameId, plan, planHash, nextStepId)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(digest(profile), record.attemptId, digest(context.origin), context.tabId, context.frameId,
            JSON.stringify(workflow), digest(workflow), workflow.steps[index + 1]?.stepId ?? null);
          this.#db.exec('COMMIT');
          return true;
        } catch (error) {
          if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
          throw error;
        }
      }
    };
  }

  recovery(profile: string) {
    const row = this.#db.prepare(`
      SELECT a.intentId, a.stepId, a.attemptId, a.state, a.createdAt, r.nextStepId
      FROM v6_recovery r JOIN v6_attempts a ON a.attemptId = r.attemptId AND a.profileHash = r.profileHash
      WHERE r.profileHash = ? AND a.state IN ('prepared', 'succeeded')
    `).get(digest(profile));
    if (!row) return null;
    const reconcile = row.state === 'prepared';
    return {
      intentId: String(row.intentId), attemptId: String(row.attemptId), reconcile,
      stepId: String(reconcile ? row.stepId : row.nextStepId), createdAt: Number(row.createdAt)
    };
  }

  recoverPlan(profile: string, attemptId: string, origins: string[]) {
    const row = this.#db.prepare(`
      SELECT originHash, tabId, frameId, plan, planHash FROM v6_recovery WHERE profileHash = ? AND attemptId = ?
    `).get(digest(profile), attemptId);
    if (!row) return null;
    const origin = origins.find(candidate => digest(candidate) === row.originHash);
    if (!origin) return null;
    try {
      const workflow: unknown = JSON.parse(String(row.plan));
      if (digest(workflow) !== row.planHash) return null;
      return { origin, tabId: Number(row.tabId), frameId: Number(row.frameId), workflow };
    } catch { return null; }
  }

  bind(intentId: string, fingerprint: string): boolean {
    this.#db.prepare('INSERT INTO v6_intents VALUES (?, ?) ON CONFLICT DO NOTHING')
      .run(intentId, fingerprint);
    return this.#db.prepare('SELECT fingerprint FROM v6_intents WHERE intentId = ?')
      .get(intentId)?.fingerprint === fingerprint;
  }

  latest(intentId: string, stepId: string): RecordState | undefined {
    const row = this.#db.prepare(`
      SELECT intentId, stepId, attemptId, attempt, baselineReceipt, state
      FROM v6_attempts WHERE intentId = ? AND stepId = ? ORDER BY attempt DESC LIMIT 1
    `).get(intentId, stepId);
    return row as RecordState | undefined;
  }

  pending(profile: string): { intentId: string; stepId: string } | null {
    const row = this.#db.prepare(`
      SELECT intentId, stepId FROM v6_attempts WHERE profileHash = ? AND state = 'prepared'
    `).get(digest(profile));
    return row ? { intentId: String(row.intentId), stepId: String(row.stepId) } : null;
  }

  prepare(record: Attempt, profile: string): boolean {
    const { intentId, stepId, attemptId, attempt, baselineReceipt } = record;
    // One atomic insert checks for another writer, even across SQLite connections.
    const result = this.#db.prepare(`
      INSERT INTO v6_attempts
        (intentId, stepId, attemptId, attempt, profileHash, baselineReceipt, state, createdAt)
      SELECT ?, ?, ?, ?, ?, ?, 'prepared', ?
      WHERE NOT EXISTS (
        SELECT 1 FROM v6_attempts WHERE intentId = ? AND stepId = ?
          AND (state != 'no_effect' OR attempt >= ?)
      ) ON CONFLICT DO NOTHING
    `).run(intentId, stepId, attemptId, attempt, digest(profile), baselineReceipt, Date.now(),
      intentId, stepId, attempt);
    return result.changes === 1;
  }

  finish(attemptId: string, state: FinalState, proofDigest: string): boolean {
    return this.#db.prepare(`
      UPDATE v6_attempts SET state = ?, proofDigest = ?, finishedAt = ?
      WHERE attemptId = ? AND state = 'prepared'
    `).run(state, proofDigest, Date.now(), attemptId).changes === 1;
  }

  close(): void { if (this.#db.isOpen) this.#db.close(); }
}
