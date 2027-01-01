import { DatabaseSync } from 'node:sqlite';
import type { Attempt, FinalState, Journal, RecordState } from './ports.js';
import { digest } from './evidence.js';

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
    `);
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
