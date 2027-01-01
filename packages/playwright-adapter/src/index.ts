import { randomUUID } from 'node:crypto';
import type { ElementHandle, Frame, JSHandle } from 'playwright';
import type { BrowserAdapter, Context, Inspection, Request, Snapshot } from '@local-workflow/engine-core';
import { contextSchema, snapshotSchema } from '@local-workflow/engine-core/contracts';

export interface FrameBinding {
  context: Context;
  scope: string;
  allowPublish?: boolean;
}

type Button = ElementHandle<Node>;
type Reservation = {
  attemptId: string;
  intentId: string;
  button: Button;
  baseline: Snapshot;
};

/** For controlled SPAs exposing the data-wf-* contract. One instance per bound frame/document. */
export class PlaywrightAdapter implements BrowserAdapter {
  readonly #frame: Frame;
  readonly #document: JSHandle<Document>;
  readonly #binding: Readonly<FrameBinding>;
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
      return { origin: doc.location.origin, entityKey: fields.wfEntity, stage: fields.wfStage, markers, receipt };
    }, this.#binding.scope);
    if (!data) return null;
    const { origin, entityKey, ...observation } = data;
    return snapshotSchema.parse({ ...observation, context: { ...this.#binding.context, origin, entityKey } });
  }

  async #buttons(req: Request): Promise<Button[]> {
    const scope = this.#frame.getByTestId(this.#binding.scope);
    const names = req.step.action.target.names;
    const byName = (name: string) => scope.getByRole('button', { name, exact: true });
    const locator = names.slice(1).reduce((result, name) => result.or(byName(name)), byName(names[0]!));
    return locator.elementHandles();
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
    const buttons = await this.#buttons(req);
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
        attemptId: req.attemptId, intentId: req.intentId, button: found, baseline: snapshot
      });
      keep = true;
      req.signal.addEventListener('abort', () => {
        if (this.#reservations.delete(targetToken)) void found.dispose().catch(() => {});
      }, { once: true });
      return { snapshot, effect, matches: 1, actionable: true, targetToken };
    } finally {
      if (!keep) await found.dispose();
    }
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
      const buttons = await this.#buttons(req);
      try {
        const unique = buttons.length === 1 && await saved.button.evaluate(
          (node, other) => node.isConnected && node === other, buttons[0]!
        );
        if (!unique || await this.#operation(saved.button, req) !== req.step.action.effect) {
          return 'not_sent';
        }
      } finally {
        await Promise.all(buttons.map(item => item.dispose()));
      }
      const current = await this.#read(req);
      if (!current || current.stage !== req.step.precondition.stage ||
          current.context.entityKey !== req.context.entityKey ||
          JSON.stringify(current.receipt) !== JSON.stringify(saved.baseline.receipt)) {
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

  async observe(req: Request): Promise<Snapshot | null> {
    return this.#read(req);
  }

  async close(): Promise<void> {
    const saved = [...this.#reservations.values()];
    this.#reservations.clear();
    await Promise.all(saved.map(item => item.button.dispose()));
    await this.#document.dispose();
  }
}
