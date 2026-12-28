const fs = require('fs');
const path = require('path');
const { validateUploadMetadata } = require('../../storage/activity-store');
const { clipFile, isClip, prefix } = require('../clip-library');

function checkUploadSource(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || !stat.size || /\.(part|ytdl|tmp)$/i.test(filePath)) throw new Error('Upload file must be final and nonempty');
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, 0) !== 1) throw new Error('Cannot read upload file');
    return stat.size;
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'Upload file does not exist' : error.message;
    throw Object.assign(new Error(`Lỗi file nguồn upload: ${filePath} (${reason})`), { type: 'upload_source' });
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function validateUpload(step, uploadPath, warnings) {
  if (!step.completion) warnings.push('Upload chưa có completion: agent sẽ hỏi cách xử lý nếu chưa xác minh được kết quả.');
  if (['hidden', 'appearedThenHidden'].includes(step.completion?.state)) warnings.push('Phần tử biến mất chỉ là tín hiệu tiến trình. Dùng điều kiện hiển thị hoặc có thể tương tác để xác nhận upload.');
  validateUploadMetadata(step);
  const inputPath = isClip(step.filePath) ? clipFile(step.folder, step.filePath.slice(prefix.length)) : uploadPath || step.filePath ||
    (step.folder && step.filename ? path.join(step.folder, step.filename) : '');
  if (!inputPath) throw new Error('Upload step needs a file path, folder + filename, or a run-time upload path');
  const resolved = path.resolve(inputPath);
  checkUploadSource(resolved);
  step.filePath = resolved;
}

function linkUpload(s, step, record) {
  if (step.action === 'upload' || !step.completion?.stage) return;
  const uploads = s.steps.slice(0, s.index).filter(item => item.upload);
  if (uploads.length > 1 && step.uploadStep === undefined) throw new Error('Chọn uploadStep để xác định file khi có nhiều bước upload.');
  const source = step.uploadStep === undefined ? uploads[0] : s.steps[step.uploadStep - 1];
  if (step.uploadStep !== undefined && (source?.action !== 'upload' || !source.upload)) throw new Error('uploadStep phải trỏ tới bước upload đã hoàn tất.');
  if (source) record.upload_step = source.number;
}

function beginUpload(s, step, record, runId, { prepareUpload, activity, mediaGuard, confirm }) {
  function recordFile() {
    if (s.runId !== runId || !s.running) return;
    record.file_path = step.filePath;
    record.page_url = step.pageUrl || s.currentUrl || '';
    record.page_name = step.pageName || '';
    if (activity) return registerFile();
  }

  async function registerFile() {
    const file = await activity.registerFile(step.filePath, { duration: s.download?.filePath === step.filePath ? s.download.duration : null,
      tag: step.folderTag || 'automation', signal: s.controller.signal });
    if (s.runId !== runId || !s.running) return;
    if (s.download?.filePath === step.filePath && s.download.asset_id && file.asset_id !== s.download.asset_id) throw new Error('Downloaded file changed before upload');
    s.uploadFile = file; record.asset_id = file.asset_id;
    if (mediaGuard) {
      const release = await mediaGuard.check(step, file, { signal: s.controller.signal, confirm: issue => confirm(s, issue) });
      if (s.runId !== runId || !s.running) { release(); return; }
      s.releaseMedia = release;
      activity.recordUploadAttempt?.(step, file, s.executionId, s.index);
    }
  }

  if (prepareUpload) return Promise.resolve(prepareUpload(step, s.currentUrl)).then(recordFile);
  return recordFile();
}

function recordUploadResult(s, body, confirmed, activity) {
  const { action, completion } = s.currentStep;
  if (action === 'upload' && activity && (confirmed || body.stage === 'file_selected')) {
    s.steps[s.index].upload = activity.recordUpload(s.currentStep, s.uploadFile, { runId: s.executionId, index: s.index,
      actualUrl: typeof body.actionUrl === 'string' ? body.actionUrl : s.currentUrl, stage: completion?.stage || null, confirmed: confirmed && body.stage === completion?.stage });
  }
  const sourceNumber = s.steps[s.index].upload_step;
  if (sourceNumber && confirmed && body.stage === completion?.stage) {
    const source = s.steps[sourceNumber - 1];
    const event = source.upload;
    source.upload = activity.recordUpload({ filePath: event.file_path, pageId: event.page_id, pageUrl: event.page_url, publicationDesc: event.description },
      event, { runId: s.executionId, index: event.step_index, actualUrl: event.actual_url, stage: body.stage, confirmed: true, postUrl: s.steps[s.index].publicationUrl });
  }
}

module.exports = { checkUploadSource, validateUpload, linkUpload, beginUpload, recordUploadResult };
