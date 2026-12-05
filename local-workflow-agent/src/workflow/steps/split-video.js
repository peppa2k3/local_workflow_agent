const { splitVideo } = require('../../integrations/video/split-video');
const { runDownload } = require('./download-video');

async function runSplit(s, step, record, runId, downloadVideo, confirm) {
  let source = step.filePath;
  if (step.url) {
    source = await runDownload(s, step, record, runId, downloadVideo, confirm);
    if (!s.running || s.runId !== runId) return;
  }
  record.file_path = source;
  const result = await splitVideo(step, source, s.controller.signal, update => {
    if (s.running && s.runId === runId) record.progress = { ...record.progress, ...update };
  });
  if (!s.running || s.runId !== runId) return;
  record.result = result;
  for (const key of Object.keys(s.runtime)) if (key.startsWith('split_')) delete s.runtime[key];
  s.runtime.split_parts = JSON.stringify(result.parts);
  for (const part of result.parts) s.runtime['split_part_' + part.index + '_path'] = part.path;
}

module.exports = { runSplit };
