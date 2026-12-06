function normalizeContract(step) {
  if (step.target !== undefined) {
    const pathKey = { openUrl: 'url', downloadVideo: 'url', openFolder: 'path' }[step.action];
    if (pathKey && typeof step.target === 'string') step[pathKey] = step.target;
    else {
      const target = typeof step.target === 'string' ? { selector: step.target } : step.target;
      if (!target || !(target.locator || target.selector)) throw Error('target cần locator hoặc selector');
      if (target.selector && !target.locator) { delete step.locator; step.locatorType = 'css'; }
      for (const key of ['locator', 'locatorType', 'selector', 'index', 'role']) {
        if (target[key] !== undefined) step[key] = target[key];
      }
    }
  }
  if (step.successCondition !== undefined) step.completion = step.successCondition;
  const effect = step.sideEffect;
  if (effect !== undefined && !(step.action === 'click' && ['menu', 'publish', 'click'].includes(effect)) &&
      effect !== step.action) throw Error('sideEffect không phù hợp với action');
  if (effect === 'menu' && (!step.completion || ![undefined, 'enabled', 'visible'].includes(step.completion.state) ||
      !(step.completion.locator || step.completion.selector))) throw Error('Menu cần điều kiện xác nhận đang mở');
  const proof = step.reconcile;
  if (proof !== undefined) {
    if (!proof || typeof proof !== 'object') throw Error('reconcile cần một điều kiện đối soát');
    if (proof.retrySelector !== undefined && (step.action !== 'upload' || typeof proof.retrySelector !== 'string' || !proof.retrySelector.trim())) throw Error('retrySelector chỉ dùng cho upload có trạng thái an toàn để gửi lại');
    if (proof.url) {
      if (!['https:', 'http:'].includes(new URL(proof.url).protocol)) throw Error('reconcile.url phải là URL bài đăng');
      if (step.action !== 'click') throw Error('Đối soát URL chỉ dùng cho bước click đăng bài');
    } else if (![proof.selector, proof.attribute, proof.value, proof.successSelector].every(v => typeof v === 'string' && v.trim())) {
      throw Error('Đối soát media/bản nháp cần selector, attribute, value và successSelector');
    }
  }
}

module.exports = { normalizeContract };
