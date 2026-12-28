const { validateDownload } = require('./download-video');
const { validateSplit } = require('../../integrations/video/split-video');
const { validateUpload } = require('./upload');
const { validateCompletion } = require('./completion');
const { normalizeContract } = require('./contract');

const supportedActions = ['splitVideo', 'downloadVideo', 'openUrl', 'openFolder', 'wait', 'waitFor', 'click', 'type', 'setDate', 'setTime', 'scroll', 'upload', 'closeTab'];

function normalizeFields(step) {
  for (const key of ['url', 'path', 'text', 'locator', 'selector', 'role', 'filePath', 'folder', 'filename', 'value', 'format']) {
    if (step[key] !== undefined) step[key] = String(step[key]);
  }
  for (const key of ['timeoutMs', 'navigationTimeoutMs', 'settleMs', 'waitAfterMs', 'ms', 'times', 'intervalMs', 'index', 'pixels']) {
    if (typeof step[key] === 'string' && step[key].trim() !== '') step[key] = Number(step[key]);
    if (key === 'pixels') {
      if (step[key] !== undefined && !Number.isFinite(step[key])) throw new Error(`Invalid ${key}`);
      continue;
    }
    const max = { timeoutMs: 3600000, times: 300000, index: 300000 }[key] ?? 720000;
    if (step[key] !== undefined && (!Number.isFinite(step[key]) || step[key] < 0 || step[key] > max)) throw new Error(`Invalid ${key}`);
  }
  if (step.clear === 'true' || step.clear === 'false') step.clear = step.clear === 'true';
  if (step.index !== undefined && !Number.isInteger(step.index)) throw new Error('index must be a nonnegative integer (0-based)');
}

function validateRetry(step) {
  if (step.onError !== undefined && !['stop', 'continue'].includes(step.onError)) throw new Error('Invalid onError (stop | continue)');
  if (step.retry !== undefined) {
    if (!step.retry || typeof step.retry !== 'object' || Array.isArray(step.retry)) throw new Error('retry must be an object { attempts, delayMs }');
    for (const [key, max] of [['attempts', 5], ['delayMs', 720000]]) {
      if (typeof step.retry[key] === 'string' && step.retry[key].trim() !== '') step.retry[key] = Number(step.retry[key]);
      const value = step.retry[key];
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > max || (key === 'attempts' && !Number.isInteger(value)))) throw new Error(`Invalid retry.${key} (0–${max})`);
    }
  }
}

function validateStep(step, uploadPath = '') {
  const warnings = [];
  if (!supportedActions.includes(step.action)) throw new Error(`Unsupported action: ${step.action}`);
  normalizeContract(step);
  normalizeFields(step);
  if (step.action === 'setDate') {
    const value = String(step.value ?? '');
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('setDate requires a valid YYYY-MM-DD value');
  }
  if (step.action === 'setTime' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(step.value ?? ''))) throw new Error('setTime requires HH:mm (00:00–23:59)');
  if (step.action === 'downloadVideo') validateDownload(step);
  if (step.action === 'splitVideo') validateSplit(step);
  if (step.action === 'openUrl') {
    const url = new URL(step.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('openUrl requires http or https');
  }
  if (step.verifyText !== undefined && (typeof step.verifyText !== 'boolean' || step.action !== 'type')) throw Error('verifyText chỉ dùng với type');
  if (step.bindMedia !== undefined && (typeof step.bindMedia !== 'boolean' || !['click', 'type'].includes(step.action))) throw Error('bindMedia chỉ dùng với click hoặc type');
  validateRetry(step);
  validateCompletion(step, warnings);
  // A click can succeed while its button remains and video/progress keeps the
  // page mutating. Navigation and explicit result conditions still wait below.
  if (step.action === 'click' && step.settleMs === undefined) step.settleMs = 0;
  if (step.action === 'click' && !step.completion) warnings.push('Click thiếu completion: kịch bản sẽ dừng ở trạng thái Chưa xác minh sau khi bấm.');
  if (step.action !== 'upload' && step.completion?.stage && step.completion.state === 'hidden') warnings.push('Cần tín hiệu hiển thị hoặc có thể tương tác để xác nhận giai đoạn đã khai báo.');
  if (step.action === 'upload') validateUpload(step, uploadPath, warnings);
  if (warnings.length) step.warnings = warnings;
  else delete step.warnings;
  return step;
}

module.exports = { validateStep, supportedActions };
