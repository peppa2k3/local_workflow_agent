const completionStages = ['uploaded', 'processed', 'published'];

function validateCompletion(step, warnings) {
  if (step.completion !== undefined) {
    if (!step.completion || typeof step.completion !== 'object' || Array.isArray(step.completion)) throw new Error('completion must be an object');
    const completion = step.completion;
    for (const key of ['allowPreview', 'replacement', 'reelLink']) {
      if (completion[key] !== undefined && typeof completion[key] !== 'boolean') throw Error('completion.' + key + ' phải là boolean');
    }
    if (completion.mediaScope !== undefined && (step.action !== 'upload' || completion.mediaScope !== 'dialog' ||
        completion.state !== 'enabled' || completion.stage === 'published')) throw Error('mediaScope cần nút sẵn sàng trong hộp thoại upload');
    if (completion.allowPreview && (completion.mediaScope !== 'dialog' || completion.stage)) throw Error('Preview không xác nhận giai đoạn đăng hoặc xử lý');
    if (completion.replacement && (step.action !== 'click' || completion.stage || completion.state !== 'enabled'))
      throw Error('replacement chỉ dùng khi chuyển bước có nút enabled');
    if (completion.reelLink && (step.action !== 'click' || !step.bindMedia || completion.stage !== 'published' ||
        !(completion.selector || completion.locator) || (completion.locatorType && completion.locatorType !== 'css') ||
        completion.state !== 'visible' || step.reconcile))
      throw Error('reelLink cần click đăng trong đúng bản nháp và selector liên kết kết quả');
    for (const key of ['mediaSelector', 'rejectSelector', 'publishSelector']) {
      if (completion[key] === undefined) continue;
      if (step.action !== 'upload' || typeof completion[key] !== 'string' || !completion[key].trim() || !(completion.locator || completion.selector)) {
        throw new Error(`completion.${key} requires upload, a CSS selector and a processing success locator`);
      }
    }
    if (step.uploadStep !== undefined && (!Number.isInteger(step.uploadStep) || step.uploadStep < 1 || !completion.stage)) throw new Error('uploadStep requires a positive step number and completion.stage');
    if (completion.state === 'appearedThenHidden' && step.action !== 'upload') throw new Error('appearedThenHidden requires upload');
    if (completion.state && !['visible', 'hidden', 'enabled', 'appearedThenHidden'].includes(completion.state)) throw new Error('Invalid completion state');
    if (typeof completion.timeoutMs === 'string' && completion.timeoutMs.trim() !== '') completion.timeoutMs = Number(completion.timeoutMs);
    // Completion waits may cover a large upload: up to 1 hour.
    if (completion.timeoutMs !== undefined && (!Number.isFinite(completion.timeoutMs) || completion.timeoutMs < 1000 || completion.timeoutMs > 3600000)) throw new Error('completion.timeoutMs must be 1000–3600000');
    if (completion.stage !== undefined && !completionStages.includes(completion.stage)) throw new Error(`completion.stage must be one of: ${completionStages.join(', ')}`);
    // The dashboard may leave an unfinished condition with only type/state. Old scenarios keep running
    // without it, but the step now says so. A condition that uses the new fields must be complete.
    if (!String(completion.locator || '').trim() && !String(completion.selector || '').trim()) {
      if (completion.timeoutMs !== undefined || completion.stage !== undefined || completion.state === 'appearedThenHidden') throw new Error('completion có timeoutMs/stage nhưng thiếu locator');
      warnings.push('completion chưa có locator nên không thể dùng để xác nhận kết quả.');
      delete step.completion;
    }
  }
}

module.exports = { completionStages, validateCompletion };
