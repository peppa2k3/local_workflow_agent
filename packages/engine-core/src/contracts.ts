// This entry point is also consumed by editors. Keep it free of Node and browser APIs.
import { z } from 'zod';

const text = z.string().min(1).max(256).refine(value => value === value.trim() && !value.includes('\0'));
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const effect = z.enum(['reversible_navigation', 'irreversible']);

export const contextSchema = z.strictObject({
  profile: text,
  origin: text.refine(value => {
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && url.origin === value;
    } catch { return false; }
  }),
  tabId: z.number().int().nonnegative(),
  frameId: z.number().int().nonnegative(),
  documentId: text,
  entityKey: text
}).readonly();

export const runSchema = z.strictObject({ intentId: id, context: contextSchema }).readonly();

const targetSchema = z.strictObject({
  scope: text,
  role: text,
  names: z.array(text).min(1).max(16).readonly(),
  testId: id.optional(),
  unique: z.literal(true)
}).readonly();

const actionSchema = z.strictObject({
  type: id,
  effect,
  target: targetSchema
}).superRefine((action, ctx) => {
  if (['upload', 'submit', 'publish'].includes(action.type.toLowerCase()) && action.effect !== 'irreversible') {
    ctx.addIssue({ code: 'custom', path: ['effect'], message: 'irreversible_required' });
  }
}).readonly();

const policySchema = z.strictObject({
  deadlineMs: z.number().int().min(1).max(120_000).default(15_000),
  maxAttempts: z.number().int().min(1).max(2).default(2)
}).readonly();

export const normalizeLabel = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
const caption = text.refine(value => value.length <= 80 && !/[\x00-\x1f]/.test(value));
const visualSchema = z.strictObject({
  mode: z.enum(['optional', 'required']),
  roi: id,
  before: caption,
  after: caption,
  language: z.enum(['eng', 'vie', 'vie+eng']).default('eng'),
  minConfidence: z.number().int().min(70).max(100).default(85)
}).superRefine((rule, ctx) => {
  if (normalizeLabel(rule.before) === normalizeLabel(rule.after)) {
    ctx.addIssue({ code: 'custom', path: ['after'], message: 'visual_change_required' });
  }
}).readonly();

export const stepSchema = z.strictObject({
  stepId: id,
  action: actionSchema,
  precondition: z.strictObject({ stage: text }).readonly(),
  postcondition: z.strictObject({ stage: text, semanticMarker: text }).readonly(),
  visualEvidence: visualSchema.optional(),
  policy: policySchema.prefault({})
}).superRefine((step, ctx) => {
  if (step.precondition.stage === step.postcondition.stage) {
    ctx.addIssue({ code: 'custom', path: ['postcondition', 'stage'], message: 'stage_change_required' });
  }
}).readonly();

export const workflowSchema = z.strictObject({
  schemaVersion: z.literal(6),
  steps: z.array(stepSchema).min(1).max(200).readonly()
}).superRefine(({ steps }, ctx) => {
  const ids = new Set<string>();
  steps.forEach((step, i) => {
    if (ids.has(step.stepId)) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'stepId'], message: 'duplicate_step_id' });
    }
    ids.add(step.stepId);
    if (i > 0 && steps[i - 1]?.postcondition.semanticMarker === step.postcondition.semanticMarker) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'postcondition', 'semanticMarker'], message: 'marker_change_required' });
    }
    if (i > 0 && steps[i - 1]?.postcondition.stage !== step.precondition.stage) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'precondition', 'stage'], message: 'stage_chain_broken' });
    }
  });
}).readonly();

export type Workflow = z.output<typeof workflowSchema>;
export type Step = z.output<typeof stepSchema>;
export type Run = z.output<typeof runSchema>;
export type Context = z.output<typeof contextSchema>;
export type Issue = { path: string; code: string };

export function issuesOf(error: z.ZodError): Issue[] {
  return error.issues.map(issue => ({
    path: issue.path.join('.'),
    code: issue.code === 'custom' ? issue.message : issue.code
  }));
}

export function compileWorkflow(input: unknown) {
  const result = workflowSchema.safeParse(input);
  return result.success
    ? { ok: true as const, workflow: result.data }
    : { ok: false as const, issues: issuesOf(result.error) };
}

// The adapter reports what it observed, never a self-declared PASS.
export const snapshotSchema = z.strictObject({
  context: contextSchema,
  stage: text,
  obstruction: z.enum(['loading', 'popup']).optional(),
  markers: z.array(text).max(128).readonly(),
  receipt: z.strictObject({ id: text, intentId: id, stepId: id, entityKey: text }).readonly().optional(),
  verdict: z.strictObject({
    attemptId: id, kind: z.enum(['no_effect', 'rejected'])
  }).readonly().optional()
}).readonly();

export const inspectionSchema = z.strictObject({
  snapshot: snapshotSchema,
  matches: z.number().int().nonnegative(),
  actionable: z.boolean(),
  locatedBy: z.enum(['name', 'testId']).optional(),
  // The trusted adapter independently classifies the resolved operation.
  effect,
  targetToken: text.optional()
}).readonly();

export type Snapshot = z.output<typeof snapshotSchema>;
export type Inspection = z.output<typeof inspectionSchema>;
