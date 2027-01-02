import { z } from 'zod';
import { compileWorkflow } from '@local-workflow/engine-core';
import { contextSchema } from '@local-workflow/engine-core/contracts';

/** The editor and prepare must enforce the same subset of the portable schema. */
export function validateMv3(input: unknown) {
  const plan = compileWorkflow(input);
  if (!plan.ok) return plan;
  const { steps } = plan.workflow;
  const scope = steps[0]!.action.target.scope;
  const issues = [];
  for (const [i, { action }] of steps.entries()) {
    if (action.target.role !== 'button' || action.target.scope !== scope ||
        !(action.type === 'click' && action.effect === 'reversible_navigation' ||
          action.type === 'publish' && action.effect === 'irreversible' && i === steps.length - 1)) {
      issues.push({ path: 'steps.' + i + '.action', code: 'unsupported_mv3_action' });
    }
  }
  return issues.length ? { ok: false as const, issues } : plan;
}

const label = contextSchema.unwrap().shape.entityKey;
export const begin = z.strictObject({
  profile: label, origin: contextSchema.unwrap().shape.origin, scope: label,
  tabId: z.number().int().nonnegative().optional(), frameId: z.number().int().nonnegative().default(0)
});
export const finish = z.strictObject({ profile: label, recordingId: z.uuid(), discard: z.boolean().default(false) });

// Only semantic hints cross the bridge. Never accept a ready-made plan, receipt or approval.
const observations = z.array(z.strictObject({
  operation: z.enum(['navigate', 'publish']), name: label, unique: z.boolean(),
  testId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).optional(),
  before: label, after: label.nullable(), marker: label.nullable()
})).max(32);

export function suggest(scope: string, input: unknown) {
  const data = observations.safeParse(input);
  if (!data.success) return null;
  const used = new Set<string>();
  const steps = data.data.map(({ operation, name, unique, testId, before, after, marker }, i) => {
    const publish = operation === 'publish';
    const id = after?.toLowerCase();
    let stepId = id && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(id) ? id : 'step-' + (i + 1);
    if (used.has(stepId)) {
      stepId = 'step-' + (i + 1);
      while (used.has(stepId)) stepId += '-copy';
    }
    used.add(stepId);
    return {
      stepId,
      action: {
        type: publish ? 'publish' : 'click', effect: publish ? 'irreversible' : 'reversible_navigation',
        target: { scope, role: 'button', ...(testId && { testId }), names: unique ? [name] : [], unique: true }
      },
      precondition: { stage: before },
      postcondition: { stage: after ?? '', semanticMarker: after && after !== before ? marker ?? '' : '' }
    };
  });
  return { schemaVersion: 6, steps };
}
