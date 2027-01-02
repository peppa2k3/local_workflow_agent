import { StepEngine } from '@local-workflow/engine-core';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';

export const context = Object.freeze({
  profile: 'test-profile', origin: 'https://fixture.test',
  tabId: 1, frameId: 0, documentId: 'doc-1', entityKey: 'draft-1'
});
export const binding = Object.freeze({ intentId: 'job-1', context });

export function step(from = 'EDIT', to = 'REVIEW', type = 'click') {
  const publish = type === 'publish';
  return {
    stepId: to.toLowerCase(),
    action: {
      type, effect: publish ? 'irreversible' : 'reversible_navigation',
      target: {
        scope: 'draft-dialog', role: 'button',
        names: publish ? ['Đăng', 'Publish'] : ['Tiếp', 'Next'], unique: true
      }
    },
    precondition: { stage: from },
    postcondition: { stage: to, semanticMarker: to + '-panel' },
    policy: { deadlineMs: 500, maxAttempts: 2 }
  };
}

export const plan = (...steps) => ({ schemaVersion: 6, steps });
export const publish = () => step('REVIEW', 'PUBLISHED', 'publish');
export const before = req => ({ context: req.context, stage: req.step.precondition.stage, markers: [req.step.precondition.stage + '-panel'] });
export const target = req => ({
  snapshot: before(req), matches: 1, actionable: true,
  effect: req.step.action.effect, targetToken: 'token-' + req.attemptId
});
export function after(req) {
  const { stage, semanticMarker } = req.step.postcondition;
  const snapshot = { context: req.context, stage, markers: [semanticMarker] };
  if (req.step.action.effect === 'irreversible') {
    snapshot.receipt = {
      id: 'receipt-1', stepId: req.step.stepId,
      intentId: req.intentId, entityKey: req.context.entityKey
    };
  }
  return snapshot;
}

export function setup(t, overrides = {}, options = {}) {
  const calls = { inspect: [], dispatch: [], observe: [] };
  const adapter = {
    async inspect(req) {
      calls.inspect.push(req.step.stepId);
      return overrides.inspect ? overrides.inspect(req) : target(req);
    },
    async dispatch(req, token) {
      calls.dispatch.push(req.step.stepId);
      return overrides.dispatch?.(req, token);
    },
    async observe(req, phase) {
      calls.observe.push(phase);
      return overrides.observe ? overrides.observe(req, phase) : after(req);
    }
  };
  const journal = options.journal ?? new SqliteJournal(':memory:');
  if (!options.journal) t.after(() => journal.close());
  const engine = new StepEngine({ adapter, journal, ...options });
  return { engine, journal, calls };
}
