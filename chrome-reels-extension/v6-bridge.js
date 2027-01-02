// Chrome injects only this function into the isolated world of the pinned document.
// No script, CSS selector, URL or executable expression is accepted from a workflow.
function v6Document(command) {
  if (Date.now() >= command.expiresAt || location.origin !== command.origin ||
      window.origin !== command.origin) throw Error('Invalid document');
  const visible = el => el.getClientRects().length > 0 &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !el.closest('[aria-hidden="true"],[inert],[hidden]');
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  const name = el => {
    const labels = el.getAttribute('aria-labelledby');
    if (labels) return normalize(labels.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' '));
    return normalize(el.getAttribute('aria-label') || el.innerText || '');
  };
  const markers = root => [...root.querySelectorAll('[data-wf-marker]')]
    .filter(el => visible(el) && el.closest('[data-wf-entity]') === root)
    .map(el => el.dataset.wfMarker);
  const buttons = root => [...root.querySelectorAll('button,[role="button"]')].filter(el =>
    el instanceof HTMLElement && (!el.hasAttribute('role') || el.getAttribute('role') === 'button') &&
    el.closest('[data-wf-entity]') === root && visible(el));
  const findRoot = () => {
    const roots = [...document.querySelectorAll('[data-testid]')].filter(el => el.dataset.testid === command.scope);
    if (roots.length !== 1 || !visible(roots[0])) return null;
    return roots[0];
  };

  if (command.kind === 'record-stop') {
    const session = globalThis.__workflowV6Recorder;
    if (!session || session.id !== command.recordingId) return null;
    return session.finish(command.discard);
  }
  const root = findRoot();
  if (!root) return command.kind === 'dispatch' ? 'not_sent' : null;
  const { wfEntity: entityKey, wfStage: stage, wfReceipt: id } = root.dataset;
  if (command.kind === 'probe') return { entityKey, stage };
  if (command.kind === 'record-start') {
    const { recordUntil, recordingId } = command;
    if (!recordingId || entityKey !== command.entityKey || !stage ||
        !Number.isFinite(recordUntil) || recordUntil <= Date.now() || recordUntil - Date.now() > 120000) return false;
    globalThis.__workflowV6Recorder?.finish(true);
    const steps = [];
    const validText = text => typeof text === 'string' && text.length > 0 && text.length <= 256 &&
      text.trim() === text && !/[\x00-\x1f]/.test(text);
    let pending;
    // Sample at the next trusted interaction or explicit stop, after the SPA has had
    // time to render. A new button node, label, toast or URL is never stage evidence.
    function settle(current) {
      if (!pending) return;
      const { step, previous } = pending;
      pending = null;
      step.after = validText(current.dataset.wfStage) ? current.dataset.wfStage : null;
      const added = markers(current).filter(key => key && !previous.has(key));
      if (step.after && step.after !== step.before && added.length === 1 && validText(added[0])) step.marker = added[0];
    }
    function finish(discard) {
      clearTimeout(timer);
      window.removeEventListener('click', capture, true);
      window.removeEventListener('pagehide', cancel);
      delete globalThis.__workflowV6Recorder;
      if (discard || Date.now() >= recordUntil) return null;
      const current = findRoot();
      if (current?.dataset.wfEntity !== entityKey) return null;
      settle(current);
      return steps;
    }
    function cancel() { finish(true); }
    function capture(event) {
      if (!event.isTrusted) return;
      const current = findRoot();
      if (Date.now() >= recordUntil || current?.dataset.wfEntity !== entityKey) return cancel();
      settle(current);
      const node = event.target instanceof Element && event.target.closest('button,[role="button"]');
      if (!node || !current.contains(node) || node.closest('[contenteditable],input,textarea,select') ||
          node.querySelector('input,textarea,select,[contenteditable]') ||
          node.matches(':disabled') || node.closest('[aria-disabled="true"]')) return;
      const operation = node.dataset.wfAction;
      if (!['navigate', 'publish'].includes(operation)) return;
      const candidates = buttons(current);
      if (!candidates.includes(node)) return;
      if (steps.length >= 32) return cancel();
      const label = name(node);
      if (!validText(label) || !validText(current.dataset.wfStage)) return cancel();
      const unique = candidates.filter(el => name(el) === label).length === 1;
      const step = { operation, name: label, unique, before: current.dataset.wfStage, after: null, marker: null };
      if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(node.dataset.testid || '') &&
          candidates.filter(el => el.dataset.testid === node.dataset.testid).length === 1) {
        step.testId = node.dataset.testid;
      }
      steps.push(step);
      pending = { step, previous: new Set(markers(current)) };
    }
    const timer = setTimeout(cancel, recordUntil - Date.now());
    globalThis.__workflowV6Recorder = { id: recordingId, finish };
    window.addEventListener('click', capture, true);
    window.addEventListener('pagehide', cancel, { once: true });
    return true;
  }
  const snapshot = { entityKey, stage, markers: markers(root) };
  if (id) snapshot.receipt = {
    id, intentId: root.dataset.wfIntent, stepId: root.dataset.wfStep, entityKey: root.dataset.wfReceiptEntity
  };
  const popup = [...document.querySelectorAll('dialog[open],[aria-modal="true"],[role="alertdialog"],[data-wf-popup]')]
    .some(el => !el.contains(root) && visible(el));
  const busy = '[aria-busy="true"],[role="progressbar"],[data-wf-loading="true"]';
  if (popup) snapshot.obstruction = 'popup';
  else if (root.matches(busy) || [...root.querySelectorAll(busy)].some(visible)) snapshot.obstruction = 'loading';
  const image = globalThis.__workflowV6Visual;
  if (command.kind === 'observe') {
    if (command.confirmVisual && (image?.key !== command.attemptId + ':after' || !image.valid())) return null;
    return snapshot;
  }
  const { type, target } = command.action;
  if (target.scope !== command.scope || target.role !== 'button' || !target.unique ||
      !['click', 'publish'].includes(type)) throw Error('Unsupported operation');
  const candidates = buttons(root);
  let matches = candidates.filter(el => target.names.includes(name(el)));
  let locatedBy = 'name';
  if (target.testId) {
    const stable = candidates.filter(el => el.dataset.testid === target.testId);
    // Never choose between competing matches, or repair a renamed publish button.
    if (!matches.length && type === 'click' && stable.length === 1) {
      matches = stable;
      locatedBy = 'testId';
    } else if (stable.length !== 1 || matches.length !== 1 || matches[0] !== stable[0]) {
      matches = [];
    }
  }
  const node = matches.length === 1 ? matches[0] : null;
  const operation = node?.dataset.wfAction;
  const effect = operation === 'publish' ? 'irreversible' : 'reversible_navigation';
  const rect = node?.getBoundingClientRect();
  const point = rect && [rect.x + rect.width / 2, rect.y + rect.height / 2];
  const actionable = Boolean(!snapshot.obstruction && node && rect.width > 0 && rect.height > 0 &&
    !node.matches(':disabled') && !node.closest('[aria-disabled="true"]') &&
    operation === (type === 'click' ? 'navigate' : 'publish') &&
    node.contains(document.elementFromPoint(...point)));
  if (command.kind === 'inspect') {
    const result = { snapshot, locatedBy, matches: matches.length, effect, actionable };
    globalThis.__workflowV6Target = null;
    if (actionable && command.entityKey === entityKey && command.stage === stage) {
      result.targetToken = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      globalThis.__workflowV6Target = {
        token: result.targetToken, attemptId: command.attemptId, node, root, point, id, operation,
        label: name(node), baseline: JSON.stringify(snapshot)
      };
    }
    return result;
  }
  if (command.kind !== 'dispatch') throw Error('Unknown command');
  const saved = globalThis.__workflowV6Target;
  globalThis.__workflowV6Target = null;
  // Send a reason code only, never a label, image, coordinates or page data.
  const reject = guard => ({ notSent: true, guard });
  if (!saved || saved.token !== command.token || saved.attemptId !== command.attemptId) return reject('reservation');
  if (saved.node !== node || saved.root !== root) return reject('replaced');
  if (saved.id !== id || saved.operation !== operation || command.entityKey !== entityKey ||
      command.stage !== stage || effect !== command.action.effect) return reject('identity');
  if (!actionable || saved.label !== name(node)) return reject('not_actionable');
  if (saved.baseline !== JSON.stringify(snapshot)) return reject('baseline');
  if (command.confirmVisual && image?.key !== command.attemptId + ':before') return reject('image_missing');
  if (image?.key === command.attemptId + ':before' && !image.valid()) return reject('image_changed');
  if (point.some((v, i) => Math.abs(v - saved.point[i]) > 1)) return reject('moved');
  if (Date.now() >= command.expiresAt) return reject('expired');
  node.click();
  return 'sent';
}

// Opening and closing a debugger between locating and clicking changes viewport
// geometry in Chrome. Keep one tab-bound session until readback, or expire it
// if the operator cancels, OCR disagrees or the agent goes away.
let visualSession;
async function releaseVisual(session) {
  if (!session || session !== visualSession) return;
  clearTimeout(session.timer);
  visualSession = undefined;
  if (!debuggerTabs.has(session.tabId)) {
    await chrome.debugger.detach({ tabId: session.tabId }).catch(() => {});
  }
}

async function holdVisual(target, command) {
  const { tabId } = target;
  if (visualSession && visualSession.tabId !== tabId) await releaseVisual(visualSession);
  if (debuggerTabs.has(tabId)) return true;
  if (!visualSession) {
    try { await chrome.debugger.attach({ tabId }, '1.3'); }
    catch { return false; }
    visualSession = { tabId };
    const opened = visualSession;
    // The banner animates in several frames. Require stable viewport measurements
    // before taking a reservation, without reading or acting on any other tab.
    let last, stableSince;
    const until = Math.min(Date.now() + 2000, command.expiresAt - 100);
    try {
      while (visualSession === opened && Date.now() < until) {
        const [item] = await chrome.scripting.executeScript({
          target, world: 'ISOLATED', func: () => [innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio]
        });
        if (item?.documentId !== command.documentId || item.frameId !== 0) break;
        const current = JSON.stringify(item.result);
        if (last !== current) { last = current; stableSince = Date.now(); }
        else if (Date.now() - stableSince >= 450) { opened.stable = true; break; }
        await new Promise(resolve => setTimeout(resolve, 80));
      }
    } finally {
      if (!opened.stable) await releaseVisual(opened);
    }
  }
  const session = visualSession;
  if (!session) return false;
  clearTimeout(session.timer);
  session.timer = setTimeout(() => { void releaseVisual(session); }, 7000);
  return true;
}

// CDP addresses one tab directly. Never fall back to a screenshot of the active window.
async function captureV6Label(command, target) {
  if (command.frameId !== 0) return null;
  const source = { tabId: target.tabId };
  const key = command.attemptId + ':' + command.phase;
  const read = async confirm => {
    if (Date.now() >= command.expiresAt) return null;
    const [item] = await chrome.scripting.executeScript({
      target, world: 'ISOLATED', func: v6Region, args: [{ ...command, key, confirm, duringCapture: confirm }]
    });
    return item?.documentId === command.documentId && item.frameId === 0 ? item.result : null;
  };
  try {
    globalThis.__v6CaptureGuard = 'session';
    if (!await holdVisual(target, command)) return null;
    globalThis.__v6CaptureGuard = 'public_region';
    const area = await read(false);
    if (!area) return null;
    const { x, y, width, height, scrollX, scrollY } = area;
    globalThis.__v6CaptureGuard = 'screenshot';
    const { data } = await chrome.debugger.sendCommand(source, 'Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false,
      clip: { x: x + scrollX, y: y + scrollY, width, height, scale: 1 }
    });
    if (!data || data.length > 65536) return null;
    globalThis.__v6CaptureGuard = 'check_region';
    const verified = await read(true);
    if (!verified) return null;
    const changed = Object.keys(area).filter(key => verified[key] !== area[key]);
    if (changed.length) {
      globalThis.__v6CaptureGuard = 'changed_' + changed.join('_');
      return null;
    }
    globalThis.__v6CaptureGuard = 'dimensions';
    // Discard captures if the browser returned a different area or unexpected scale.
    const bytes = Uint8Array.from(atob(data.slice(0, 32)), char => char.charCodeAt(0));
    const header = new DataView(bytes.buffer);
    if (Math.abs(header.getUint32(16) - width * area.dpr) > 1 ||
        Math.abs(header.getUint32(20) - height * area.dpr) > 1) return null;
    globalThis.__v6CaptureGuard = 'captured';
    return data;
  } catch { return null; }
}

async function runV6Command(command, client, workerId, call) {
  const correlation = { workerId, commandId: command.commandId };
  let result;
  try {
    if (command.useVisual || ['dispatch', 'record-start', 'capture'].includes(command.kind)) {
      const current = await chrome.storage.local.get(['profile', 'clientId']);
      if (current.profile !== client.profile || current.clientId !== client.clientId) return;
    }
    if (command.kind === 'dispatch') {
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
    if (command.kind === 'capture') {
      const data = await captureV6Label(command, target);
      return call('/v6/result', { ...correlation, ok: true, value: data }, client);
    }
    if (command.useVisual && command.kind === 'inspect') await holdVisual(target, command);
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
    if (command.kind === 'dispatch') {
      globalThis.__v6DispatchGuard = value?.guard || null;
      if (value?.notSent === true) value = 'not_sent';
    }
    if (command.kind === 'observe' && command.confirmVisual && visualSession?.tabId === tabId) {
      await releaseVisual(visualSession);
    }
    if (value && command.kind === 'probe') {
      value = { context: { ...context, entityKey: value.entityKey }, stage: value.stage };
    } else if (value && ['observe', 'inspect'].includes(command.kind)) {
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
