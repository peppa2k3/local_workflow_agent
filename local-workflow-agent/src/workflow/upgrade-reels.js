const blueprints = require('./reels-blueprints');
const { validatePublication } = require('./attempt-policy');
const { isClip } = require('./clip-library');

const CREATE = 'Tạo thước phim';
const NEXT = 'Tiếp';
const POST = 'Đăng';
const CAPTION = 'Mô tả thước phim của bạn...';
const indirectUploads = ['Thêm video hoặc kéo và thả', 'Tải video lên cho Thước phim'];
const ref = (value, name) => typeof value === 'string' && new RegExp('^\\{\\{\\s*' + name + '\\s*\\}\\}$').test(value);
const target = (step, action, locator) => step?.action === action && step.locator === locator &&
  (step.locatorType === 'role' || step.locatorType === 'text') && (step.role === 'button' || !step.role);

// Recognize only the two previously shipped action sequences. Unknown/custom
// workflows remain unchanged and must pass the normal publication guard.
// Never edit a saved document, its profile, variables or assignments silently.
function upgradeLegacyReels(scenario) {
  const source = scenario?.steps;
  if (!Array.isArray(source)) return scenario;
  try { validatePublication(source); return scenario; } catch { /* eligible legacy flow? */ }
  if (source.some(s => !s || s.sideEffect || s.reconcile || s.bindMedia || s.verifyText || s.target || s.successCondition ||
      s.onError || s.retry || s.completion?.stage === 'published' || s.selector || (s.index !== undefined && s.action !== 'type'))) return scenario;
  // A closeTab is supported only at the very end; a redundant waitFor must
  // immediately precede the exact final Post click, not an unrelated step.
  const closes = source.filter(s => s.action === 'closeTab');
  if (closes.length > 1 || closes.length && source.at(-1) !== closes[0]) return scenario;
  for (let i = 0; i < source.length; i++) if (source[i].action === 'waitFor' &&
      !(target(source[i], 'waitFor', POST) && target(source[i + 1], 'click', POST))) return scenario;
  const core = source.filter(s => !['wait', 'waitFor', 'closeTab'].includes(s.action));
  const signature = core.map(s => s.action).join(',');
  const kind = signature === 'downloadVideo,openUrl,upload,type,click,click' ? 'direct' :
    signature === 'downloadVideo,openUrl,click,upload,click,click,type,click' ? 'indirect' : null;
  if (!kind) return scenario;
  const [download, open] = core;
  const upload = core[kind === 'direct' ? 2 : 3];
  const caption = core[kind === 'direct' ? 3 : 6];
  if (!ref(download.url, 'video_url') || !ref(download.directory, 'thu_muc_tai') || !ref(open.url, 'reels_url') ||
      !ref(caption.text, 'ten_phim') || caption.locator !== CAPTION || caption.locatorType !== 'role' ||
      caption.role !== 'presentation' || caption.clear === false ||
      !(ref(upload.filePath, 'download_file_path') || isClip(upload.filePath)) ||
      !target(core.at(-1), 'click', POST)) return scenario;
  if (kind === 'direct' && !(target(upload, 'upload', CREATE) && target(core[4], 'click', NEXT))) return scenario;
  if (kind === 'indirect' && !(target(core[2], 'click', CREATE) && indirectUploads.some(name => target(upload, 'upload', name)) &&
      target(core[4], 'click', NEXT) && target(core[5], 'click', NEXT))) return scenario;
  const steps = structuredClone(blueprints[kind]);
  steps[0] = structuredClone(download); // honor quality/language/cache settings
  const newUpload = steps[kind === 'direct' ? 2 : 3];
  newUpload.locator = upload.locator; // preserve the actual old layout's upload-button label
  newUpload.filePath = upload.filePath;
  if (upload.folder !== undefined) newUpload.folder = upload.folder;
  if (kind === 'indirect') steps[2].completion.locator = upload.locator;
  if (closes.length) steps.push(structuredClone(closes[0])); // only after verified publish
  validatePublication(steps);
  return { ...scenario, steps };
}
module.exports = { upgradeLegacyReels };
