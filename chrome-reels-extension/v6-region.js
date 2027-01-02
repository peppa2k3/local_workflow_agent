// Shared by the isolated MV3 world and the controlled Playwright fixture.
// Return geometry only. Neither the DOM label nor other page text leaves the document.
function v6Region(query) {
  if (window !== top || window.origin !== query.origin || location.origin !== query.origin ||
      window.visualViewport?.scale !== 1 || document.visibilityState === 'prerender') return null;
  const visible = el => el.getClientRects().length && el.checkVisibility({
    checkOpacity: true, checkVisibilityCSS: true
  }) && !el.closest('[hidden],[inert],[aria-hidden="true"]');
  const roots = [...document.querySelectorAll('[data-testid]')].filter(el => el.dataset.testid === query.scope);
  const root = roots[0];
  if (roots.length !== 1 || root.dataset.wfEntity !== query.entityKey || root.dataset.wfStage !== query.stage ||
      !visible(root)) return null;
  const regions = [...root.querySelectorAll('[data-wf-visual]')].filter(el => el.dataset.wfVisual === query.roi);
  const label = regions[0];
  if (regions.length !== 1 || !label.matches('span,div,p,h1,h2,h3,h4,h5,h6,output') ||
      label.dataset.wfPublic !== 'true' || label.closest('[data-wf-entity]') !== root ||
      label.closest('[data-wf-private],[contenteditable],[role="textbox"]') ||
      label.childElementCount || label.shadowRoot || !visible(label)) return null;
  const value = label.textContent.trim();
  // Limit opt-in to a short static status. Reject identifiers, links and generated artwork.
  if (!value || value.length > 80 || /[@\r\n]|:\/\/|\d{6}/.test(value) ||
      getComputedStyle(label).backgroundImage !== 'none' ||
      ['::before', '::after'].some(pseudo => !['none', 'normal'].includes(getComputedStyle(label, pseudo).content))) return null;
  const rect = label.getBoundingClientRect();
  const x = Math.ceil(rect.left), y = Math.ceil(rect.top);
  const width = Math.floor(rect.right) - x, height = Math.floor(rect.bottom) - y;
  if (width < 12 || height < 10 || width > 512 || height > 128 || x < 0 || y < 0 ||
      rect.right > innerWidth || rect.bottom > innerHeight || devicePixelRatio > 3) return null;
  // Reject overlaps even when pointer-events:none would hide them from hit testing.
  for (const el of document.querySelectorAll('body *')) {
    if (el.contains(label)) continue;
    const box = el.getBoundingClientRect();
    if (box.width && box.height && box.left < x + width && box.right > x && box.top < y + height &&
        box.bottom > y && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  }
  for (const dx of [1, width / 2, width - 1]) {
    for (const dy of [1, height / 2, height - 1]) {
      if (document.elementFromPoint(x + dx, y + dy) !== label) return null;
    }
  }
  const bounds = { x, y, width, height, scrollX, scrollY, dpr: devicePixelRatio,
    viewportWidth: innerWidth, viewportHeight: innerHeight };
  if (query.confirm) {
    const saved = globalThis.__workflowV6Visual;
    if (saved?.key !== query.key || saved.label !== label || !saved.valid(query.duringCapture)) return null;
  } else {
    const text = label.textContent;
    globalThis.__workflowV6Visual = {
      key: query.key, label,
      valid(duringCapture = false) {
        const box = label.getBoundingClientRect();
        // The debugger banner can resize the viewport temporarily. At dispatch
        // and final readback the original geometry is still mandatory.
        const resized = duringCapture && (innerWidth !== bounds.viewportWidth || innerHeight !== bounds.viewportHeight);
        const samePosition = box.left === rect.left && box.top === rect.top;
        return root.isConnected && label.isConnected && label.closest('[data-wf-entity]') === root &&
          root.dataset.wfEntity === query.entityKey && root.dataset.wfStage === query.stage &&
          label.dataset.wfVisual === query.roi && label.dataset.wfPublic === 'true' && label.textContent === text &&
          (resized || samePosition) && box.width === rect.width && box.height === rect.height &&
          scrollX === bounds.scrollX && scrollY === bounds.scrollY && devicePixelRatio === bounds.dpr && visible(label);
      }
    };
  }
  return bounds;
}
if (typeof module !== 'undefined') module.exports = v6Region;
