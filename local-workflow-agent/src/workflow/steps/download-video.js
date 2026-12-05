const { validateVideo } = require('../../integrations/video/video-download');
const { isClip, clipFile, prefix } = require('../clip-library');

function validateDownload(step) {
  validateVideo(step);
  if (!step.directory) throw new Error('Video download requires directory');
  if (isClip(step.url)) clipFile(step.directory, step.url.slice(prefix.length));
}

async function runDownload(s, step, record, runId, downloadVideo, confirm) {
  const download = await downloadVideo({ ...step, action: 'downloadVideo' }, s.controller.signal, { confirm: issue => confirm(s, issue) });
  if (s.runId !== runId || !s.running) return;
  if (download.verified !== true || !download.filePath) throw new Error('Download must finish final-file verification before continuing');
  s.download = download;
  Object.assign(record, { file_path: download.filePath, asset_id: download.asset_id || null, reused: download.reused === true });
  Object.assign(s.runtime, { download_title: download.title, download_file_name: download.name, download_file_path: download.filePath, download_id: download.id });
  return download.filePath;
}

module.exports = { validateDownload, runDownload };
