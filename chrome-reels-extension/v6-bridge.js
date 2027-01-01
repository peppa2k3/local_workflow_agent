// Chrome injects only this function into the isolated world of the pinned document.
// No script, CSS selector, URL or executable expression is accepted from a workflow.
function v6Document(command) {
  if (Date.now() >= command.expiresAt || location.origin !== command.origin ||
      window.origin !== command.origin) throw Error('Invalid document');
  const roots = [...document.querySelectorAll('[data-testid]')].filter(el => el.dataset.testid === command.scope);
  if (roots.length > 1) throw Error('Ambiguous scope');
  const root = roots[0];
  const visible = el => el.getClientRects().length > 0 &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !el.closest('[aria-hidden="true"],[inert],[hidden]');
  if (!root || !visible(root)) return command.kind === 'dispatch' ? 'not_sent' : null;
  const { wfEntity: entityKey, wfStage: stage, wfReceipt: id } = root.dataset;
  if (command.kind === 'probe') return { entityKey, stage };
  const snapshot = {
    entityKey, stage,
    markers: [...root.querySelectorAll('[data-wf-marker]')]
      .filter(el => visible(el) && el.closest('[data-wf-entity]') === root)
      .map(el => el.dataset.wfMarker)
  };
  if (id) snapshot.receipt = {
    id, intentId: root.dataset.wfIntent, stepId: root.dataset.wfStep, entityKey: root.dataset.wfReceiptEntity
  };
  if (command.kind === 'observe') return snapshot;
  const { type, target } = command.action;
  if (target.scope !== command.scope || target.role !== 'button' || !target.unique ||
      !['click', 'publish'].includes(type)) throw Error('Unsupported operation');
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  const name = el => {
    const labels = el.getAttribute('aria-labelledby');
    if (labels) return normalize(labels.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' '));
    return normalize(el.getAttribute('aria-label') || el.innerText || '');
  };
  const matches = [...root.querySelectorAll('button,[role="button"]')].filter(el =>
    el instanceof HTMLElement && (!el.hasAttribute('role') || el.getAttribute('role') === 'button') &&
    el.closest('[data-wf-entity]') === root && visible(el) && target.names.includes(name(el)));
  const node = matches.length === 1 ? matches[0] : null;
  const operation = node?.dataset.wfAction;
  const effect = operation === 'publish' ? 'irreversible' : 'reversible_navigation';
  const rect = node?.getBoundingClientRect();
  const point = rect && [rect.x + rect.width / 2, rect.y + rect.height / 2];
  const actionable = Boolean(node && rect.width > 0 && rect.height > 0 &&
    !node.matches(':disabled') && !node.closest('[aria-disabled="true"]') &&
    operation === (type === 'click' ? 'navigate' : 'publish') &&
    node.contains(document.elementFromPoint(...point)));
  if (command.kind === 'inspect') {
    const result = { snapshot, matches: matches.length, effect, actionable };
    globalThis.__workflowV6Target = null;
    if (actionable && command.entityKey === entityKey && command.stage === stage) {
      result.targetToken = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      globalThis.__workflowV6Target = {
        token: result.targetToken, attemptId: command.attemptId, node, root, point, id, operation
      };
    }
    return result;
  }
  if (command.kind !== 'dispatch') throw Error('Unknown command');
  const saved = globalThis.__workflowV6Target;
  globalThis.__workflowV6Target = null;
  if (!saved || saved.token !== command.token || saved.attemptId !== command.attemptId ||
      saved.node !== node || saved.root !== root || saved.id !== id || saved.operation !== operation ||
      command.entityKey !== entityKey || command.stage !== stage || effect !== command.action.effect ||
      !actionable || point.some((v, i) => Math.abs(v - saved.point[i]) > 1) ||
      Date.now() >= command.expiresAt) return 'not_sent';
  node.click();
  return 'sent';
}

async function runV6Command(command, client, workerId, call) {
  const correlation = { workerId, commandId: command.commandId };
  let result;
  try {
    if (command.kind === 'dispatch') {
      const current = await chrome.storage.local.get(['profile', 'clientId']);
      if (current.profile !== client.profile || current.clientId !== client.clientId) return;
      const claim = await call('/v6/claim', correlation, client);
      if (!claim.ok) return;
    }
    let tabId = command.tabId;
    if (command.kind === 'probe' && tabId === undefined) {
      const tabs = (await chrome.tabs.query({})).filter(tab => {
        try { return new URL(tab.url).origin === command.origin; } catch { return false; }
      });
      if (tabs.length !== 1) throw Error('Select a unique tab');
      tabId = tabs[0].id;
    }
    const tab = await chrome.tabs.get(tabId);
    if (new URL(tab.url).origin !== command.origin || Date.now() >= command.expiresAt) throw Error('Stale tab');
    const target = command.kind === 'probe'
      ? { tabId, frameIds: [command.frameId] }
      : { tabId, documentIds: [command.documentId] };
    const [injection] = await chrome.scripting.executeScript({
      target, world: 'ISOLATED', func: v6Document, args: [command]
    });
    if (!injection?.documentId || injection.frameId !== command.frameId ||
        (command.kind !== 'probe' && injection.documentId !== command.documentId) ||
        injection.result === undefined) throw Error('Missing document evidence');
    const context = {
      profile: client.profile, tabId, frameId: injection.frameId,
      documentId: injection.documentId, origin: command.origin
    };
    let value = injection.result;
    if (value && command.kind === 'probe') {
      value = { context: { ...context, entityKey: value.entityKey }, stage: value.stage };
    } else if (value && command.kind !== 'dispatch') {
      const snapshot = command.kind === 'inspect' ? value.snapshot : value;
      snapshot.context = { ...context, entityKey: snapshot.entityKey };
      delete snapshot.entityKey;
    }
    result = { ...correlation, ok: true, value };
  } catch {
    result = { ...correlation, ok: false };
  }
  // A failed POST cannot cause another input. The host can request readback.
  await call('/v6/result', result, client);
}
