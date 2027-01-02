import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { ElementHandle, Frame, JSHandle } from 'playwright';
import type { BrowserAdapter, Context, Inspection, Request, Snapshot } from '@local-workflow/engine-core';
import { contextSchema, snapshotSchema } from '@local-workflow/engine-core/contracts';

export interface FrameBinding {
  context: Context;
  scope: string;
  allowPublish?: boolean;
  allowVisual?: boolean;
}

type Region = { x: number; y: number; width: number; height: number };
type RegionQuery = {
  key: string; origin: string; scope: string; entityKey: string; roi: string; stage: string; confirm: boolean;
};
const require = createRequire(import.meta.url);
type Button = ElementHandle<Node>;
type Reservation = {
  attemptId: string;
  intentId: string;
  button: Button;
  label: string;
  locatedBy: 'name' | 'testId';
  baseline: Snapshot;
};

/** For controlled SPAs exposing the data-wf-* contract. One instance per bound frame/document. */
export class PlaywrightAdapter implements BrowserAdapter {
  readonly #frame: Frame;
  readonly #document: JSHandle<Document>;
  readonly #binding: Readonly<FrameBinding>;
  #captureKey = '';
  readonly #reservations = new Map<string, Reservation>();

  private constructor(frame: Frame, document: JSHandle<Document>, binding: FrameBinding) {
    this.#frame = frame;
    this.#document = document;
    this.#binding = Object.freeze(binding);
  }

  static async bind(frame: Frame, binding: FrameBinding): Promise<PlaywrightAdapter> {
    const context = contextSchema.parse(binding.context);
    if (!binding.scope.trim() || new URL(frame.url()).origin !== context.origin) {
      throw new Error('frame_binding_mismatch');
    }
    const handle = await frame.evaluateHandle(() => document);
    return new PlaywrightAdapter(frame, handle, { ...binding, context });
  }

  #guard(req: Request) {
    req.signal.throwIfAborted();
    const { context, scope, allowPublish } = this.#binding;
    const { target, type } = req.step.action;
    if (this.#frame.isDetached() || new URL(this.#frame.url()).origin !== context.origin ||
        (Object.keys(context) as (keyof Context)[]).some(key => req.context[key] !== context[key])) {
      throw new Error('frame_binding_mismatch');
    }
    if (target.scope !== scope || target.role !== 'button' ||
        !(type === 'click' || (type === 'publish' && allowPublish === true))) {
      throw new Error('unsupported_action');
    }
  }

  async #read(req: Request): Promise<Snapshot | null> {
    this.#guard(req);
    // All fields come from one DOM turn. An old document handle cannot follow a reload.
    const data = await this.#document.evaluate((doc, scope) => {
      if (doc !== document) throw new Error('document_changed');
      const roots = [...doc.querySelectorAll<HTMLElement>('[data-testid]')]
        .filter(node => node.dataset.testid === scope);
      if (roots.length > 1) throw new Error('ambiguous_scope');
      const root = roots[0];
      const visible = (node: HTMLElement) => node.getClientRects().length > 0 &&
        node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        !node.closest('[aria-hidden="true"],[inert]');
      if (!root || !visible(root)) return null;
      const fields = root.dataset;
      const markers = [...root.querySelectorAll<HTMLElement>('[data-wf-marker]')]
        .filter(node => visible(node) && node.closest('[data-wf-entity]') === root)
        .map(node => node.dataset.wfMarker);
      const receipt = fields.wfReceipt ? {
        id: fields.wfReceipt, intentId: fields.wfIntent,
        stepId: fields.wfStep, entityKey: fields.wfReceiptEntity
      } : undefined;
      const popup = [...doc.querySelectorAll<HTMLElement>('dialog[open],[aria-modal="true"],[role="alertdialog"],[data-wf-popup]')]
        .some(el => !el.contains(root) && visible(el));
      const busy = '[aria-busy="true"],[role="progressbar"],[data-wf-loading="true"]';
      const loading = root.matches(busy) || [...root.querySelectorAll<HTMLElement>(busy)].some(visible);
      return { origin: doc.location.origin, entityKey: fields.wfEntity, stage: fields.wfStage, markers, receipt,
        obstruction: popup ? 'popup' : loading ? 'loading' : undefined };
    }, this.#binding.scope);
    if (!data) return null;
    const { origin, entityKey, ...observation } = data;
    return snapshotSchema.parse({ ...observation, context: { ...this.#binding.context, origin, entityKey } });
  }

  async #buttons(req: Request) {
    const scope = this.#frame.getByTestId(this.#binding.scope);
    const names = req.step.action.target.names;
    const byName = (name: string) => scope.getByRole('button', { name, exact: true });
    const locator = names.slice(1).reduce((result, name) => result.or(byName(name)), byName(names[0]!));
    const testId = req.step.action.target.testId;
    if (!testId) return { buttons: await locator.elementHandles(), locatedBy: 'name' as const };
    const stable = scope.getByRole('button').and(scope.getByTestId(testId));
    const [nameCount, ids] = await Promise.all([locator.count(), stable.count()]);
    if (ids !== 1 || nameCount > 1) return { buttons: [], locatedBy: 'name' as const };
    if (!nameCount && req.step.action.type === 'click') {
      return { buttons: await stable.elementHandles(), locatedBy: 'testId' as const };
    }
    return { buttons: await locator.and(stable).elementHandles(), locatedBy: 'name' as const };
  }

  async #operation(button: Button, req: Request) {
    const action = await button.evaluate((element, scope) => {
      if (!(element instanceof Element)) return null;
      const root = element.closest<HTMLElement>('[data-wf-entity]');
      if (root?.dataset.testid !== scope) return null;
      return element.getAttribute('data-wf-action');
    }, this.#binding.scope);
    if (action === 'navigate' && req.step.action.type === 'click') return 'reversible_navigation';
    if (action === 'publish' && req.step.action.type === 'publish') return 'irreversible';
    throw new Error('unsupported_target');
  }

  async inspect(req: Request): Promise<Inspection | null> {
    const snapshot = await this.#read(req);
    if (!snapshot) return null;
    if (snapshot.obstruction) return { snapshot, matches: 0, effect: req.step.action.effect, actionable: false };
    const { buttons, locatedBy } = await this.#buttons(req);
    const found = buttons[0];
    if (!found || buttons.length !== 1) {
      await Promise.all(buttons.map(item => item.dispose()));
      return { snapshot, effect: req.step.action.effect, matches: buttons.length, actionable: false };
    }
    let keep = false;
    try {
      const effect = await this.#operation(found, req);
      const ready = await found.click({ trial: true, timeout: Math.max(1, Math.min(400, req.remainingMs)) })
        .then(() => true, () => false);
      this.#guard(req);
      if (!ready) return { snapshot, effect, matches: 1, actionable: false };
      const targetToken = randomUUID();
      this.#reservations.set(targetToken, {
        attemptId: req.attemptId, intentId: req.intentId, button: found, baseline: snapshot,
        locatedBy, label: await this.#label(found)
      });
      keep = true;
      req.signal.addEventListener('abort', () => {
        if (this.#reservations.delete(targetToken)) void found.dispose().catch(() => {});
      }, { once: true });
      return { snapshot, effect, matches: 1, actionable: true, targetToken, locatedBy };
    } finally {
      if (!keep) await found.dispose();
    }
  }

  async #label(button: Button) {
    return button.evaluate(node => node instanceof Element
      ? JSON.stringify([node.getAttribute('aria-label'), node.getAttribute('aria-labelledby'), node.textContent]) : '');
  }

  async dispatch(req: Request, token: string): Promise<void | 'not_sent'> {
    this.#guard(req);
    const saved = this.#reservations.get(token);
    if (!saved || saved.attemptId !== req.attemptId || saved.intentId !== req.intentId) {
      return 'not_sent';
    }
    this.#reservations.delete(token);
    const deadline = performance.now() + req.remainingMs;
    let invoked = false;
    try {
      const { buttons, locatedBy } = await this.#buttons(req);
      try {
        const unique = buttons.length === 1 && await saved.button.evaluate(
          (node, other) => node.isConnected && node === other, buttons[0]!
        );
        if (!unique || saved.locatedBy !== locatedBy || saved.label !== await this.#label(saved.button) ||
            await this.#operation(saved.button, req) !== req.step.action.effect) {
          return 'not_sent';
        }
      } finally {
        await Promise.all(buttons.map(item => item.dispose()));
      }
      const current = await this.#read(req);
      if (!current || current.stage !== req.step.precondition.stage ||
          current.context.entityKey !== req.context.entityKey ||
          current.obstruction || JSON.stringify(current) !== JSON.stringify(saved.baseline) ||
          !await this.#stillValid(req, 'before')) {
        return 'not_sent';
      }
      req.signal.throwIfAborted();
      // Pin this handle for the click. A replacement node may only prove a stage via observe().
      const timeout = Math.min(500, Math.floor(deadline - performance.now()));
      if (timeout <= 0) return 'not_sent';
      invoked = true;
      await saved.button.click({ timeout });
    } catch (error) {
      if (!invoked) return 'not_sent';
      throw error;
    } finally {
      await saved.button.dispose().catch(() => {});
    }
  }

  async #region(req: Request, phase: 'before' | 'after', confirm: boolean) {
    const rule = req.step.visualEvidence;
    if (!rule || !this.#binding.allowVisual || this.#frame.parentFrame() || req.context.frameId !== 0) return null;
    this.#guard(req);
    const current = await this.#read(req);
    const stage = (phase === 'before' ? req.step.precondition : req.step.postcondition).stage;
    if (!current || current.obstruction || current.stage !== stage || current.context.entityKey !== req.context.entityKey) return null;
    // The optional workspace integration uses exactly the same public-region checks as MV3.
    const region = require('../../../chrome-reels-extension/v6-region.js') as (query: RegionQuery) => Region | null;
    return this.#frame.evaluate(region, {
      key: req.attemptId + ':' + phase, origin: req.context.origin, entityKey: req.context.entityKey,
      scope: this.#binding.scope, roi: rule.roi, stage, confirm
    });
  }

  async #stillValid(req: Request, phase: 'before' | 'after') {
    if (this.#captureKey !== req.attemptId + ':' + phase) return !req.confirmVisual;
    return Boolean(await this.#region(req, phase, true));
  }

  async capture(req: Request, phase: 'before' | 'after') {
    const region = await this.#region(req, phase, false);
    if (!region) return null;
    const { x, y, width, height } = region;
    const bytes = await this.#frame.page().screenshot({
      type: 'png', scale: 'css', clip: { x, y, width, height }, timeout: Math.min(2000, req.remainingMs)
    });
    if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height ||
        !await this.#region(req, phase, true)) return null;
    this.#captureKey = req.attemptId + ':' + phase;
    return bytes;
  }

  async observe(req: Request): Promise<Snapshot | null> {
    if (req.confirmVisual && !await this.#stillValid(req, 'after')) return null;
    return this.#read(req);
  }

  async close(): Promise<void> {
    const saved = [...this.#reservations.values()];
    this.#reservations.clear();
    await Promise.all(saved.map(item => item.button.dispose()));
    await this.#document.dispose();
  }
}
