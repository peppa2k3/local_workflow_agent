(() => {
  if (globalThis.__localWorkflowBridge) return;
  globalThis.__localWorkflowBridge = true;
  let busy = false;
  let picking = false;
  let cancelPicker = null;
  let currentRunId = null;
  let currentToken;
  let cancelled = false;
  // True once an input that may have a side effect has been sent to the page; lets the worker decide if a retry is safe.
  let dispatched = false;
  let pendingClick, clickWatch, mediaSession;
  function requireMedia(step, element) {
    if (!step.bindMedia) return;
    if (!step.flowId || mediaSession?.flowId !== step.flowId ||
        !mediaSession.dialog.isConnected || activeDialog() !== mediaSession.dialog ||
        !mediaSession.dialog.contains(element)) {
      throw Object.assign(new Error('Đã đổi bản nháp hoặc hộp thoại. Kiểm tra lại trước khi thao tác.'), { type: 'draft_changed' });
    }
  }
  let actionAbort = new AbortController();
  const checkCancelled = () => { if (cancelled) throw new Error('Stopped'); };
  let lastMutation = Date.now();
  new MutationObserver(() => { lastMutation = Date.now(); }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const sleep = ms => new Promise((resolve, reject) => {
    checkCancelled();
    const signal = actionAbort.signal;
    const abort = () => { clearTimeout(timer); reject(new Error('Stopped')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
  const send = message => new Promise(resolve => {
    chrome.runtime.sendMessage({ ...message, runId: currentRunId, token: currentToken }, response => {
      resolve(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : response);
    });
  });

  const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
  const actionId = () => crypto.getRandomValues(new Uint32Array(4)).join('-');
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return element.isConnected && rect.width > 0 && rect.height > 0 && style.visibility === 'visible' &&
      !element.closest('[inert]') && (element.checkVisibility?.({ opacityProperty: true }) ?? true);
  };
  const activeDialog = () => {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visible);
    return dialogs.at(-1) || null;
  };
  const pointerEnabled = element => visible(element) && !element.closest(':disabled, [aria-disabled="true"]') &&
    getComputedStyle(element).pointerEvents !== 'none';
  const hits = (element, x, y) => {
    const top = document.elementFromPoint(x, y);
    return top === element || Boolean(top && element.contains(top));
  };
  const pointerPoint = element => {
    if (!pointerEnabled(element)) return null;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (left >= right || top >= bottom) return null;
    const x = Math.floor((left + right) / 2), y = Math.floor((top + bottom) / 2);
    return hits(element, x, y) ? { x, y } : null;
  };
  const receivesPointer = element => Boolean(pointerPoint(element));
  const nameOf = element => normalize(element.getAttribute('aria-label') ||
    (element.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ') ||
    element.innerText || element.getAttribute('title'));

  function matches(step, includeHidden = false) {
    const type = step.locatorType || 'css';
    const value = step.locator ?? step.selector;
    if (!value) throw new Error('Locator is empty');
    let elements = [];
    if (type === 'css') elements = [...document.querySelectorAll(value)];
    else if (type === 'xpath') {
      const result = document.evaluate(value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < result.snapshotLength; i++) elements.push(result.snapshotItem(i));
    } else if (type === 'role') {
      if (!step.role) throw new Error('Role is empty');
      const tags = { button: 'button', link: 'a', textbox: 'input,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]' };
      elements = [...document.querySelectorAll(`[role="${CSS.escape(step.role)}"],${tags[step.role] || 'nosuchtag'}`)]
        .filter(element => nameOf(element) === normalize(value));
    } else if (type === 'text') {
      elements = [...document.querySelectorAll('button,a,[role="button"],[role="link"],label,span,p,div')]
        .filter(element => normalize(element.innerText) === normalize(value));
      elements = elements.filter(element => ![...element.children].some(child => normalize(child.innerText) === normalize(value)));
    } else if (type === 'label') {
      elements = [...document.querySelectorAll('label')]
        .filter(label => normalize(label.innerText) === normalize(value))
        .map(label => label.control || label.querySelector('input,textarea,select') || label);
      elements.push(...[...document.querySelectorAll('input[aria-label],textarea[aria-label],[contenteditable][aria-label]')]
        .filter(element => normalize(element.getAttribute('aria-label')) === normalize(value)));
    } else if (type === 'placeholder') {
      elements = [...document.querySelectorAll('input[placeholder],textarea[placeholder]')]
        .filter(element => normalize(element.getAttribute('placeholder')) === normalize(value));
    } else if (type === 'testid') {
      elements = [...document.querySelectorAll('[data-testid]')]
        .filter(element => element.getAttribute('data-testid') === value);
    } else throw new Error(`Unknown locator type: ${type}`);
    const candidates = [...new Set(elements)].filter(element => element instanceof Element && (includeHidden || visible(element)));
    const dialog = activeDialog();
    const insideDialog = dialog ? candidates.filter(element => dialog.contains(element)) : [];
    return insideDialog.length ? insideDialog : candidates;
  }

  function selectMatch(step, found, typing = false) {
    if (step.index !== undefined && found[step.index]) return found[step.index];
    if (step.index === undefined && found.length === 1) return found[0];
    if (typing && ['role', 'label', 'placeholder', 'text'].includes(step.locatorType)) {
      const editors = new Set(); let ambiguous = false;
      for (const target of found) {
        try { const editor = editableFor(target); if (editor) editors.add(editor); }
        catch { ambiguous = true; }
      }
      // DOM wrappers and dialog scoping can change the match count. Recover a
      // stale index only when those exact semantic matches identify one editor.
      if (!ambiguous && editors.size === 1) return [...editors][0];
    }
    if (step.index === undefined && found.length > 1) throw new Error(`Locator matches ${found.length} elements. Set index (0-based) or use a more specific locator.`);
    return null;
  }

  async function find(step, includeHidden = false, actionable = false, typing = false, deadline = Date.now() + (step.timeoutMs || 10000)) {
    let matchCount = 0, ambiguity = null;
    while (Date.now() < deadline) {
      checkCancelled();
      const found = matches(step, includeHidden); matchCount = found.length;
      // An explicit index refers to the same visible match before and after
      // scrolling; filtering obscured elements must not silently shift it.
      let target = null;
      try { target = selectMatch(step, found, typing); ambiguity = null; }
      catch (error) {
        // A list can briefly hold two matches while the page renders; keep polling until the timeout.
        if (!/^Locator matches/.test(error.message)) throw error;
        ambiguity = error;
      }
      if (target && (!actionable || receivesPointer(target))) return target;
      await sleep(200);
    }
    if (ambiguity) throw ambiguity;
    throw Object.assign(new Error(`Element not actionable or not found: ${step.locator || step.selector}${step.index === undefined ? '' : ` (index ${step.index}; ${matchCount} visible matches)`}`), { type: matchCount ? 'element_not_actionable' : 'element_not_found' });
  }

  function describe(element) {
    const role = element.getAttribute('role') || ({ BUTTON: 'button', A: 'link' })[element.tagName];
    const name = nameOf(element);
    if (role && name) return { locatorType: 'role', role, locator: name };
    if (element.getAttribute('placeholder')) return { locatorType: 'placeholder', locator: element.getAttribute('placeholder') };
    if (element.getAttribute('data-testid')) return { locatorType: 'testid', locator: element.getAttribute('data-testid') };
    if (element.id && !/\d{4,}/.test(element.id)) return { locatorType: 'css', locator: `#${CSS.escape(element.id)}` };
    const text = normalize(element.innerText);
    if (text && text.length < 100) return { locatorType: 'text', locator: text };
    const parts = [];
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const siblings = [...node.parentElement.children].filter(item => item.tagName === node.tagName);
      parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})`);
    }
    return { locatorType: 'css', locator: `body > ${parts.join(' > ')}` };
  }

  function startPicker(id) {
    picking = true;
    const outline = document.createElement('div');
    Object.assign(outline.style, { position: 'fixed', pointerEvents: 'none', border: '2px solid #587cff',
      background: '#587cff33', zIndex: '2147483647', left: '0', top: '0' });
    document.documentElement.append(outline);
    let selected = null;
    const move = event => {
      selected = event.target.closest('input,textarea,[contenteditable="true"],[contenteditable="plaintext-only"],button,[role="button"],a,select,label') || event.target;
      const rect = selected.getBoundingClientRect();
      Object.assign(outline.style, { left: `${rect.left}px`, top: `${rect.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px` });
    };
    const finish = locator => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keydown, true);
      outline.remove(); picking = false; cancelPicker = null;
      send({ type: 'pickResult', payload: { id, locator } });
    };
    const click = event => {
      event.preventDefault(); event.stopImmediatePropagation();
      const element = selected || event.target;
      const locator = describe(element);
      const found = matches(locator);
      if (found.length > 1) {
        const index = found.findIndex(item => item === element || element.contains(item));
        if (index >= 0) locator.index = index;
      }
      finish(locator);
    };
    const keydown = event => { if (event.key === 'Escape') finish(null); };
    cancelPicker = () => finish(null);
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', keydown, true);
  }

  async function clickElement(step, deadline = Date.now() + (step.timeoutMs || 10000)) {
    while (Date.now() < deadline) {
      const { clickId } = await clickPoint(step, deadline);
      const element = pendingClick.element;
      const response = await send({ type: 'input', kind: 'click', clickId });
      dispatched ||= response?.dispatched !== false;
      if (response?.ok) return element;
      if (response?.errorType !== 'target_changed' || response.dispatched !== false) {
        throw Object.assign(new Error(response?.error || 'Click failed'), { type: response?.errorType });
      }
    }
    throw Object.assign(new Error('Click target kept changing before dispatch'), { type: 'target_changed' });
  }

  function sameClickTarget({ step, element }) {
    try { requireMedia(step, element); } catch { return false; }
    const found = matches(step);
    return (step.index === undefined ? (found.length === 1 && found[0]) : found[step.index]) === element;
  }

  async function clickPoint(step, deadline = Date.now() + (step.timeoutMs || 10000)) {
    let scrolled;
    while (Date.now() < deadline) {
      const element = await find(step, false, false, false, deadline);
      requireMedia(step, element);
      if (scrolled !== element) {
        element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        scrolled = element;
      }
      const point = pointerPoint(element);
      await sleep(60);
      const current = pointerPoint(element);
      if (!current || point?.x !== current.x || point.y !== current.y || !sameClickTarget({ step, element })) continue;
      const clickId = actionId();
      pendingClick = { clickId, step, element, ...current };
      return { clickId };
    }
    throw Object.assign(new Error(`Click target is moving, blocked or disabled: ${step.locator || step.selector}`), { type: 'element_not_actionable' });
  }

  // CDP mouse events are routed by coordinates. Block them if hit-testing or
  // the locator changes again between validation and the browser's dispatch.
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    window.addEventListener(type, event => {
      const pending = pendingClick;
      if (!pending?.armedUntil || Date.now() > pending.armedUntil || !event.isTrusted || event.button !== 0 ||
          event.clientX !== pending.x || event.clientY !== pending.y) return;
      if (pending.blocked || cancelled || !pointerEnabled(pending.element) || !hits(pending.element, pending.x, pending.y) ||
          !pending.element.contains(event.target) || !sameClickTarget(pending)) {
        pending.blocked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (type === 'click') {
        pending.clicked = true;
        if (pending.step.action === 'click' && pending.step.completion) startClickWatch(pending);
      }
    }, true);
  }

  function fileInputFor(element) {
    const isFile = node => node instanceof HTMLInputElement && node.type === 'file' && !node.matches(':disabled');
    if (element instanceof HTMLInputElement && element.type === 'file') return isFile(element) ? element : null;
    if (isFile(element?.control)) return element.control;
    const scopes = element ? [element, activeDialog()] : [activeDialog(), document];
    for (const scope of scopes) {
      if (!scope) continue;
      const inputs = [...scope.querySelectorAll('input[type="file"]')].filter(isFile);
      if (inputs.length) return inputs.length === 1 ? inputs[0] : null;
    }
    return null;
  }

  async function fillDateTime(step) {
    await clickElement(step);
    const element = await find(step, false, true);
    if (!(element instanceof HTMLInputElement)) throw new Error('Ngày/giờ cần một input');
    const date = step.action === 'setDate';
    const value = String(step.value ?? '');
    if (date) {
      const parsed = new Date(`${value}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error('Ngày phải có định dạng YYYY-MM-DD hợp lệ');
    } else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('Giờ phải có định dạng HH:mm');
    let formatted = value;
    const nativeType = date ? 'date' : 'time';
    if (element.type !== nativeType) {
      if (!['text', 'search', 'tel'].includes(element.type)) throw new Error(`Input phải là ${nativeType} hoặc text`);
      if (date) {
        const [year, month, day] = value.split('-');
        const formats = { 'DD/MM/YYYY': `${day}/${month}/${year}`, 'MM/DD/YYYY': `${month}/${day}/${year}`, 'YYYY-MM-DD': value };
        formatted = formats[step.format || 'DD/MM/YYYY'];
        if (!formatted) throw new Error('Định dạng ngày không hỗ trợ');
      }
    }
    if (element.readOnly || element.disabled) throw new Error('Input ngày/giờ không cho phép nhập');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, formatted);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.blur();
    if (element.value !== formatted || !element.validity.valid) throw new Error('Trang từ chối giá trị ngày/giờ (kiểm tra min/max/step và định dạng)');
  }

  const isTextInput = element => element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(element.type));
  function editableRoot(element) {
    if (!element) return null;
    if (isTextInput(element)) return element;
    if (element.isContentEditable) {
      while (element.parentElement?.isContentEditable) element = element.parentElement;
      return element;
    }
    return null;
  }
  function editableFor(target) {
    const direct = editableRoot(target) || editableRoot(target?.control);
    if (direct) return direct;
    const candidates = [...new Set([...target.querySelectorAll('input,textarea,[contenteditable]')].map(editableRoot).filter(Boolean))].filter(visible);
    if (candidates.length > 1) throw new Error('Vùng được chọn có nhiều ô nhập. Chọn chính xác input hoặc contenteditable.');
    return candidates[0] || null;
  }
  function positionCaret(element, clear) {
    if (element.readOnly || element.closest(':disabled,[aria-disabled="true"]')) throw new Error('Ô nhập bị khóa hoặc chỉ đọc');
    element.focus({ preventScroll: true });
    if (document.activeElement !== element && !element.contains(document.activeElement)) return false;
    if (isTextInput(element)) {
      if (clear) element.select();
      else if (typeof element.selectionStart === 'number') element.setSelectionRange(element.value.length, element.value.length);
      return true;
    }
    const selection = window.getSelection();
    const range = document.createRange(); range.selectNodeContents(element);
    if (!clear) range.collapse(false);
    selection.removeAllRanges(); selection.addRange(range);
    return element.contains(selection.anchorNode) && element.contains(selection.focusNode);
  }
  async function typeText(step) {
    let target = await find(step, false, false, true);
    requireMedia(step, target);
    const targetName = nameOf(target), originalDialog = activeDialog();
    const previousFocus = document.activeElement;
    let element = editableFor(target);
    const clickTarget = element || target;
    clickTarget.scrollIntoView({ block: 'center', inline: 'center' });
    await sleep(200);
    const point = pointerPoint(clickTarget);
    if (!point) throw new Error('Vùng nhập đang bị che hoặc không thể click');
    const clicked = await send({ type: 'input', kind: 'click', ...point });
    if (!clicked?.ok) throw new Error(clicked?.error || 'Click input failed');
    const deadline = Date.now() + (step.timeoutMs ?? 10000);
    while (Date.now() < deadline) {
      checkCancelled();
      const active = editableRoot(document.activeElement);
      // Clicking a placeholder can replace it or open a separate editor.
      if (active && (active !== previousFocus || target.contains(active) || active.contains(target))) element = active;
      else if (target.isConnected) element = editableFor(target);
      else {
        const scope = originalDialog?.isConnected ? originalDialog : activeDialog();
        const scoped = candidates => candidates.filter(candidate => !scope || scope.contains(candidate));
        let replacement = selectMatch(step, scoped(matches(step)), true);
        if (!replacement && targetName) {
          const labelled = {locatorType: 'label', locator: targetName, index: step.index};
          replacement = selectMatch(labelled, scoped(matches(labelled)), true);
        }
        if (replacement) { target = replacement; element = editableFor(target); }
      }
      if (element?.isConnected && visible(element) && positionCaret(element, step.clear !== false)) {
        requireMedia(step, element);
        const read = () => (isTextInput(element) ? element.value : element.innerText).replace(/\r\n/g, '\n').normalize('NFC');
        const expected = ((step.clear === false ? read() : '') + String(step.text ?? '')).replace(/\r\n/g, '\n').normalize('NFC');
        dispatched = true;
        const response = await send({ type: 'input', kind: 'text', text: String(step.text ?? ''), clear: step.clear !== false });
        if (!response?.ok) throw new Error(response?.error || 'Typing failed');
        if (step.verifyText) {
          // Controlled editors may revert a value after the browser accepts Input.insertText.
          let stable = 0;
          for (let i = 0; i < 12; i++) {
            await sleep(100);
            checkCancelled();
            if (!element.isConnected || !visible(element)) break;
            requireMedia(step, element);
            stable = read() === expected ? stable + 1 : 0;
            if (stable >= 3) return;
          }
          throw Object.assign(new Error('Ô mô tả không giữ đúng nội dung đã nhập.'), { type: 'text_mismatch' });
        }
        return;
      }
      await sleep(100);
    }
    throw new Error('Không tìm thấy ô nhập có focus/con trỏ. Chọn input, textarea hoặc contenteditable.');
  }

  async function upload(step) {
    const deadline = Date.now() + (step.timeoutMs || 10000);
    const hasLocator = Boolean(step.locator || step.selector);
    const includeHidden = ['css', 'xpath'].includes(step.locatorType || 'css');
    const locate = async () => {
      try { return hasLocator ? await find(step, includeHidden, false, false, deadline) : null; }
      catch (error) { throw Object.assign(error, { message: 'Không xác định được input/nút chọn file: ' + error.message }); }
    };
    let target = await locate();
    let prepared = false;
    const initialDialog = activeDialog();
    const existingInputs = new Set(document.querySelectorAll('input[type="file"]'));
    try {
      const associated = target && fileInputFor(target);
      if (target && !(target instanceof HTMLInputElement && target.type === 'file') &&
          !(associated && (target.control === associated || target.contains(associated)))) {
        const ready = await send({ type: 'input', kind: 'prepareUpload' });
        if (!ready?.ok) throw new Error(ready?.error || 'Cannot prepare file chooser');
        prepared = true;
        try { target = await clickElement(step, deadline); }
        catch (error) { throw Object.assign(error, { message: 'Click mở hộp chọn file thất bại: ' + error.message }); }
      }

      // A chooser's CDP node is authoritative. For custom dialogs that expose an
      // input without opening a chooser, only accept an input tied to this trigger.
      while (Date.now() < deadline) {
        checkCancelled();
        const status = prepared ? await send({ type: 'input', kind: 'chooserStatus' }) : null;
        if (prepared && !status?.ok) throw new Error(status?.error || 'Cannot check file chooser');
        if (!prepared) target = await locate();
        let input = status?.opened ? null : fileInputFor(target);
        const dialog = activeDialog();
        if (prepared && input && existingInputs.has(input) && !target?.contains(input) &&
            target?.control !== input && (dialog === initialDialog || !dialog?.contains(input))) input = null;
        if (!status?.opened && !input) {
          await sleep(100);
          continue;
        }
        const marker = input ? actionId() : null;
        input?.setAttribute('data-local-agent-upload-id', marker);
        let response;
        try {
          if (step.completion?.state === 'appearedThenHidden') watchUpload(step.completion, step.token);
          else if (step.completion?.selector || step.completion?.locator) startMediaCheck(step);
          response = await send({
            type: 'input', kind: 'upload', filePath: step.filePath, fileSize: step.fileSize, chooserOpened: Boolean(status?.opened),
            selector: marker ? `[data-local-agent-upload-id="${marker}"]` : undefined
          });
        } finally {
          input?.removeAttribute('data-local-agent-upload-id');
        }
        dispatched ||= response?.dispatched !== false;
        if (response?.ok) {
          await sleep(step.waitAfterMs ?? 500);
          return;
        }
        // The trigger may have run, but this particular file assignment did not.
        // Re-resolve the input in the open UI without clicking the trigger again.
        if (!status?.opened && response?.errorType === 'target_changed' && response.dispatched === false) {
          await sleep(100);
          continue;
        }
        throw Object.assign(new Error(response?.error || 'Upload failed'), { type: response?.errorType });
      }
      throw Object.assign(new Error(prepared ? 'Quá hạn chờ filechooser hoặc input của hộp chọn file' : 'Không xác định được input[type=file]'), {
        type: prepared ? 'filechooser_timeout' : 'upload_input_missing'
      });
    } finally {
      if (prepared) await send({ type: 'input', kind: 'cancelUpload' });
    }
  }

  async function execute(step, runId) {
    switch (step.action) {
      case 'waitFor':
        await find(step, false, true);
        break;
      case 'click':
        await clickElement(step);
        break;
      case 'type': {
        await typeText(step);
        break;
      }
      case 'setDate':
      case 'setTime':
        await fillDateTime(step);
        break;
      case 'upload':
        await upload(step);
        break;
      case 'scroll':
        for (let i = 0; i < (step.times || 1); i++) {
          const state = await send({ type: 'state' });
          if (!state?.running || state.runId !== runId) throw new Error('Stopped');
          dispatched = true;
          const response = await send({
            type: 'input', kind: 'wheel',
            x: Math.floor(innerWidth / 2), y: Math.floor(innerHeight / 2),
            pixels: step.pixels || 650
          });
          if (!response?.ok) throw new Error(response?.error || 'Scroll failed');
          if (i + 1 < (step.times || 1)) await sleep(step.intervalMs || 2500);
        }
        break;
      default:
        throw new Error(`Unsupported browser action: ${step.action}`);
    }
  }

  // Same decision rules as before, plus a reason so a timeout can say what was actually seen.
  let mediaCheck;
  function startMediaCheck(step) {
    const condition = step.completion;
    const name = step.filePath.split(/[\\/]/).pop();
    const mediaSelector = condition.mediaSelector || '[data-file-name]';
    const media = () => [...document.querySelectorAll(mediaSelector)].filter(row => {
      if (row.hasAttribute('data-file-name')) return row.getAttribute('data-file-name') === name;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (walker.currentNode.textContent.trim() === name) return true;
      return false;
    });
    const previous = new Set(media());
    const scoped = condition.mediaScope === 'dialog';
    const videos = () => [...document.querySelectorAll('video')].filter(el => visible(el) &&
      (el.currentSrc || el.src).startsWith('blob:') && el.readyState >= 1);
    const priorSources = new Set([...document.querySelectorAll('video')].map(el => el.currentSrc || el.src));
    if (scoped) mediaSession = null;
    const previousSignals = new Set(matches(condition).filter(el => !scoped || receivesPointer(el)));
    for (const selector of [condition.rejectSelector, condition.publishSelector]) {
      if (selector) document.querySelector(selector);
    }
    mediaCheck = { token: step.token, probe() {
      const rows = media();
      if ([...previous].some(row => !rows.includes(row))) return {};
      const fresh = rows.filter(row => !previous.has(row));
      let row = fresh[0];
      let scope = row;
      if (scoped) {
        const dialog = activeDialog();
        if (!dialog || fresh.length > 1) return {};
        // A preview is only a readiness signal, never proof of publication.
        if (!row && condition.allowPreview && !dialog.querySelector(mediaSelector)) {
          const previews = videos().filter(el => dialog.contains(el) && !priorSources.has(el.currentSrc || el.src));
          if (previews.length === 1) row = previews[0];
        }
        if (!row || !dialog.contains(row) || !visible(row) ||
            dialog.querySelectorAll(mediaSelector).length > 1) return {};
        scope = dialog;
      } else if (fresh.length !== 1) return {};
      if (condition.rejectSelector) {
        const rejected = [scope, ...scope.querySelectorAll(condition.rejectSelector)].find(el => el.matches(condition.rejectSelector) && visible(el));
        if (rejected) return { rejected: true, reason: rejected.textContent.trim() || name };
      }
      const signals = matches(condition).filter(el => scope.contains(el) && !previousSignals.has(el) &&
        !el.matches('img,video,picture,canvas,progress,input[type=file]'));
      const success = condition.index === undefined ? signals.length === 1 && signals[0] : signals[condition.index];
      if (!success || (condition.state === 'enabled' && !receivesPointer(success))) return { identified: true, reason: 'chờ trạng thái thành công của media' };
      if (condition.publishSelector) {
        const buttons = [...document.querySelectorAll(condition.publishSelector)].filter(visible);
        if (buttons.length !== 1 || !receivesPointer(buttons[0])) return { identified: true, reason: 'chờ nút đăng khả dụng' };
      }
      if (scoped) mediaSession = { flowId: step.flowId, dialog: scope };
      return { satisfied: true };
    } };
  }

  let progressWatch;
  function watchUpload(condition, token) {
    progressWatch?.observer.disconnect();
    const watch = { token, seen: false, finished: false };
    const observe = () => {
      const elements = matches(condition);
      const visible = condition.index === undefined ? elements.length > 0 : Boolean(elements[condition.index]);
      if (visible) watch.seen = true;
      else if (watch.seen) { watch.finished = true; watch.observer.disconnect(); }
    };
    watch.observer = new MutationObserver(observe);
    progressWatch = watch;
    observe();
    watch.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  // Start on the trusted click, before the SPA can replace nodes or remove a toast.
  // Record a fresh link, not the mere disappearance of the editor.
  function startClickWatch({ step, element }) {
    clickWatch?.dispose();
    const condition = step.completion;
    const reelId = a => /^\/reel\/(\d+)\/?$/.exec(a.pathname)?.[1];
    const oldLinks = condition.reelLink && new Set([...document.querySelectorAll('a[href*="/reel/"]')].map(reelId));
    const watch = { token: step.token, flowId: step.flowId, result: null };
    let armed = !conditionStatus(condition).satisfied;
    function observe() {
      try {
        if (condition.reelLink) {
          const links = matches(condition).filter(a => {
            if (!(a instanceof HTMLAnchorElement) || a.origin !== location.origin ||
                !reelId(a) || oldLinks.has(reelId(a))) return false;
            const status = normalize(a.closest('[role="status"],[role="alert"]')?.innerText);
            return /^(?:(?:thước phim|reel)(?: của bạn)? đã được đăng|đã đăng (?:thước phim|reel)|(?:your )?reel (?:has been )?published)(?:[.!…\s]|$)/iu.test(status);
          });
          if (links.length !== 1) return;
          watch.result = { satisfied: true, publicationUrl: links[0].origin + links[0].pathname };
        } else {
          const status = conditionStatus(condition);
          if (!status.satisfied) { armed = true; return; }
          if (!armed && !(condition.replacement && !element.isConnected)) return;
          if (condition.state === 'hidden') return;
          watch.result = { ...status, observed: true };
        }
        watch.dispose();
      } catch { watch.dispose(); }
    }
    const observer = new MutationObserver(observe);
    // A late status can arrive during the operator's read-only review window.
    watch.reel = Boolean(condition.reelLink);
    const timeout = setTimeout(() => watch.dispose(), (condition.timeoutMs || step.navigationTimeoutMs || 30000) + (watch.reel ? 35000 : 2000));
    watch.dispose = () => { observer.disconnect(); clearTimeout(timeout); };
    clickWatch = watch;
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  }
  function conditionStatus(condition, token) {
    if (token && clickWatch?.token === token && clickWatch.result) return clickWatch.result;
    if (condition.reelLink) return { satisfied: false, matched: 0, reason: 'chờ liên kết thước phim mới' };
    if (condition.state === 'appearedThenHidden') return { satisfied: progressWatch?.token === token && progressWatch?.finished === true };
    const elements = matches(condition);
    if (condition.state === 'hidden') {
      const satisfied = condition.index === undefined ? elements.length === 0 : !elements[condition.index];
      return { satisfied, matched: elements.length, reason: satisfied ? '' : `còn ${elements.length} phần tử đang hiển thị` };
    }
    const element = condition.index === undefined ? (elements.length === 1 ? elements[0] : null) : elements[condition.index];
    const satisfied = Boolean(element && (condition.state !== 'enabled' || receivesPointer(element)));
    let reason = '';
    if (!satisfied) reason = !elements.length ? 'chưa thấy phần tử' : !element ? `khớp ${elements.length} phần tử, hãy đặt index hoặc locator cụ thể hơn` : 'phần tử bị che hoặc disabled';
    return { satisfied, matched: elements.length, reason };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type === 'cancelPicker') { cancelPicker?.(); respond({ ok: true }); return; }
    if (message.type === 'endWatch') {
      if (mediaCheck?.token === message.token) mediaCheck = null;
      if (clickWatch?.token === message.token && (!clickWatch.reel || !message.review)) clickWatch.dispose();
      if (progressWatch?.token === message.token) { progressWatch.observer.disconnect(); progressWatch = null; }
      respond({ ok: true }); return;
    }
    if (message.type === 'inspectAttempt') {
      const step = message.step;
      let observation = 'unknown', evidence;
      try {
        if (location.origin === new URL(step.originUrl).origin) {
          if (step.completion?.reelLink) {
            if (clickWatch?.flowId === step.flowId && clickWatch?.token === step.proofToken && clickWatch.result?.publicationUrl) {
              observation = 'satisfied'; evidence = clickWatch.result.publicationUrl;
            }
          } else if (step.sideEffect === 'menu') {
            const status = conditionStatus(step.completion);
            if (status.satisfied) observation = 'satisfied';
            else {
              const targets = matches(step);
              const target = step.index === undefined ? targets.length === 1 && targets[0] : targets[step.index];
              if (status.matched === 0 && target && target.getAttribute('aria-expanded') === 'false' && receivesPointer(target)) observation = 'closed';
            }
          } else if (step.reconcile) {
            const proof = step.reconcile;
            const items = [...document.querySelectorAll(proof.selector)].filter(el => el.getAttribute(proof.attribute) === proof.value);
            const success = items.length === 1 && [...items[0].querySelectorAll(proof.successSelector)].some(visible);
            if (success) {
              const publish = step.completion?.publishSelector;
              const buttons = publish ? [...document.querySelectorAll(publish)].filter(visible) : [];
              if (!publish || (buttons.length === 1 && receivesPointer(buttons[0]))) {
                observation = 'satisfied'; evidence = proof.value;
              }
            } else if (items.length === 1 && proof.retrySelector && [...items[0].querySelectorAll(proof.retrySelector)].some(visible)) {
              observation = 'safe_to_retry'; evidence = proof.value;
            }
          }
        }
        respond({ ok: true, observation, evidence });
      } catch (error) { respond({ ok: false, error: error.message }); }
      return;
    }
    if (message.type === 'uploadStatus') {
      try { respond({ ok: true, ...(mediaCheck && mediaCheck.token === message.token ? mediaCheck.probe() : {}) }); }
      catch (error) { respond({ ok: false, error: error.message }); }
      return;
    }
    if (message.type === 'conditionStatus') {
      try { respond({ ok: true, ...conditionStatus(message.condition, message.token) }); }
      catch (error) { respond({ ok: false, error: error.message }); }
      return;
    }
    if (message.type === 'cancel') {
      if (message.runId === currentRunId && message.token === currentToken) { cancelled = true; actionAbort.abort(); }
      respond({ ok: true }); return;
    }
    if (message.type === 'ready') {
      respond({ ok: true, bridgeVersion: 5, readyState: document.readyState, href: location.href, quietForMs: Date.now() - lastMutation });
      return;
    }
    if (message.type === 'validateClick' || message.type === 'finishClick') {
      const pending = pendingClick;
      if (message.type === 'finishClick') {
        if (pending?.clickId === message.clickId) pendingClick = null;
        respond({ ok: true, clicked: pending?.clickId === message.clickId ? pending.clicked === true : null });
        return;
      }
      const point = pending?.clickId === message.clickId && !cancelled && sameClickTarget(pending) && pointerPoint(pending.element);
      if (point && pending.step.bindMedia) {
        try { requireMedia(pending.step, pending.element); }
        catch (error) { respond({ ok: false, error: error.message, errorType: error.type, dispatched: false }); return; }
      }
      if (point && pending.step.sideEffect === 'menu' &&
          (conditionStatus(pending.step.completion).matched !== 0 || pending.element.getAttribute('aria-expanded') !== 'false')) {
        respond({ ok: false, error: 'Menu đã mở hoặc thiếu tín hiệu cho phép mở', errorType: 'menu_state_changed', dispatched: false });
        return;
      }
      if (!point || point.x !== pending.x || point.y !== pending.y) {
        if (pending?.clickId === message.clickId) pendingClick = null;
        respond({ ok: false, error: 'Click target changed before dispatch', errorType: 'target_changed', dispatched: false });
        return;
      }
      pending.armedUntil = Date.now() + 1500;
      respond({ ok: true, ...point });
      return;
    }
    if (message.type === 'startPicker') {
      if (!picking && !busy) startPicker(message.id);
      respond({ ok: true }); return;
    }
    if (!['execute', 'clickPoint'].includes(message.type)) return;
    if (busy || picking) { respond({ ok: false, error: 'Page is busy', dispatched: false }); return; }
    busy = true; currentRunId = message.runId; currentToken = message.step.token; cancelled = false; dispatched = false; actionAbort = new AbortController();
    (async () => {
      if (message.type === 'clickPoint') return { ok: true, ...await clickPoint(message.step) };
      await execute(message.step, message.runId);
      return { ok: true, textVerified: message.step.action === 'type' && message.step.verifyText === true };
    })().catch(error => ({ ok: false, error: String(error.message || error), errorType: error.type, dispatched }))
      .then(respond).finally(() => { busy = false; currentRunId = null; currentToken = undefined; });
    return true;
  });
  send({ type: 'wake' });
})();
