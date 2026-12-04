const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { binary, run, probeVideo, validateVideo } = require('./video-download');

function seconds(value) {
  const match = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(String(value));
  const n = match ? +match[1] * 3600 + +match[2] * 60 + +match[3] : /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw Error('Expected positive seconds or HH:MM:SS');
  return n;
}

function explicitCuts(value) {
  if (value == null || value === '') return [];
  const values = Array.isArray(value) ? value : String(value).split(',');
  return values.map(t => seconds(String(t).trim()));
}

function validateSplit(step) {
  if (Boolean(step.url) === Boolean(step.filePath)) throw Error('splitVideo requires exactly one URL or filePath');
  if (step.url) {
    validateVideo(step);
    if (!step.directory) throw Error('Video download requires directory');
  } else if (!path.isAbsolute(step.filePath)) throw Error('splitVideo requires an absolute filePath');
  if (step.directory && !path.isAbsolute(step.directory)) throw Error('Expected an absolute output directory');
  if (step.prefix && (typeof step.prefix !== 'string' || /[<>:"/\\|?*\x00-\x1f]/.test(step.prefix))) throw Error('Invalid output prefix');
  if (!['accurate', 'fast'].includes(step.cutMode ?? 'accurate')) throw Error('Invalid cutMode');
  if (step.maxDriftSeconds != null && !(Number.isFinite(+step.maxDriftSeconds) && +step.maxDriftSeconds >= 0)) throw Error('Invalid maxDriftSeconds');
  if ((step.mode ?? 'byCount') === 'byCount') {
    if (!['number', 'string'].includes(typeof step.count) || !Number.isSafeInteger(+step.count) || +step.count < 1) throw Error('Expected a positive integer part count');
    const cuts = explicitCuts(step.cutPoints);
    if (cuts.length && (cuts.length !== +step.count - 1 || cuts.some((t, i) => i && t <= cuts[i - 1]))) throw Error('Expected N-1 increasing cut points');
  } else if (step.mode === 'byDuration') {
    seconds(step.duration);
    if (explicitCuts(step.cutPoints).length) throw Error('cutPoints requires byCount');
  } else throw Error('Invalid split mode');
}

function planCuts(step, duration) {
  const interval = step.mode === 'byDuration' ? seconds(step.duration) : duration / +step.count;
  const count = step.mode === 'byDuration' ? Math.ceil(Math.round(duration * 1e6) / Math.round(interval * 1e6)) : +step.count;
  // Segment timestamps are passed as one Windows process argument.
  if (!Number.isSafeInteger(count) || count < 1 || count > 2000) throw Error('At most 2000 parts per run');
  const cuts = explicitCuts(step.cutPoints);
  if (cuts.length && cuts.at(-1) >= duration) throw Error('Cut points must precede the end of the video');
  return cuts.length ? cuts : Array.from({ length: count - 1 }, (_, i) => (i + 1) * interval);
}

// Reclaim an interrupted run when its output directory is used again.
async function recoverStaging(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const owner = /^\.split-(\d+)-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.exec(entry.name);
    if (!owner || !entry.isDirectory()) continue;
    try { process.kill(Number(owner[1]), 0); }
    catch (error) {
      if (error.code !== 'ESRCH') continue;
      const stale = path.join(directory, entry.name);
      // Only private media outputs are expected. Leave unknown contents alone.
      try {
        const files = await fs.readdir(stale, { withFileTypes: true });
        if (files.some(f => !f.isFile() || !/^(?:segments\.csv|(?:.*_)?part\d+\.mp4)$/i.test(f.name))) continue;
        for (const f of files) await fs.unlink(path.join(stale, f.name));
        await fs.rmdir(stale);
      } catch (cleanup) {
        if (!['ENOENT', 'EBUSY', 'EPERM', 'ENOTEMPTY'].includes(cleanup.code)) throw cleanup;
      }
    }
  }
}

async function splitVideo(step, source, signal, progress) {
  const ffmpeg = binary('ffmpeg', 'FFMPEG_PATH');
  const media = await probeVideo(source, ffmpeg, signal);
  if (!Number.isFinite(media.duration)) throw Error('Cannot determine source duration');
  const cuts = planCuts(step, media.duration);
  const count = cuts.length + 1;
  const directory = step.directory || path.dirname(source);
  const stem = step.prefix || path.parse(source).name;
  await fs.mkdir(directory, { recursive: true });
  await recoverStaging(directory);
  signal.throwIfAborted();
  const id = randomUUID();
  const staging = path.join(directory, '.split-' + process.pid + '-' + id);
  const output = path.join(directory, 'split-' + id);
  await fs.mkdir(staging);
  const fast = step.cutMode === 'fast';
  try {
    const times = cuts.map(t => t.toFixed(6)).join(',');
    const codec = fast ? ['-c', 'copy'] : ['-c:v', 'libx264', '-bf', '0', '-c:a', 'aac'];
    if (times && !fast) codec.push('-force_key_frames', times);
    const target = times ? ['-f', 'segment', '-segment_times', times, '-reset_timestamps', '1',
      ...(!fast && media.fps > 0 ? ['-segment_time_delta', (0.5 / media.fps).toFixed(6)] : []),
      '-segment_list', 'segments.csv', '-segment_list_type', 'csv', '-segment_start_number', '1', 'part%d.mp4'] : ['part1.mp4'];
    await run(ffmpeg, ['-nostdin', '-v', 'error', '-progress', 'pipe:1', '-i', source, '-map', '0:V:0', '-map', '0:a:0?', ...codec, ...target],
      { cwd: staging, signal, onProgress: progress });
    const names = await fs.readdir(staging);
    if (names.filter(n => /^part\d+\.mp4$/.test(n)).length !== count) throw Error('FFmpeg could not produce the requested part count');
    const tolerance = fast ? Number(step.maxDriftSeconds ?? 2) : Math.max(0.1, 2 / (media.fps || 25));
    if (times) {
      const rows = (await fs.readFile(path.join(staging, 'segments.csv'), 'utf8')).trim().split(/\r?\n/);
      for (const [i, cut] of cuts.entries()) {
        const start = Number(rows[i + 1]?.split(',')[1]);
        if (!Number.isFinite(start) || Math.abs(start - cut) > tolerance) throw Error('Cut exceeds allowed drift at part ' + (i + 2));
      }
      await fs.unlink(path.join(staging, 'segments.csv'));
    }
    const parts = [];
    for (let index = 1; index <= count; index++) {
      const file = path.join(staging, 'part' + index + '.mp4');
      const info = await probeVideo(file, ffmpeg, signal);
      const sizeBytes = (await fs.stat(file)).size;
      if (!sizeBytes || (media.audioCodec && !info.audioCodec)) throw Error('Incomplete part ' + index);
      const expected = (cuts[index - 1] ?? media.duration) - (cuts[index - 2] ?? 0);
      if (Math.abs(info.duration - expected) > 2 * tolerance + 0.05) throw Error('Unexpected duration for part ' + index);
      const name = stem + '_part' + index + '.mp4';
      await fs.rename(file, path.join(staging, name));
      parts.push({ index, path: path.join(output, name), durationSeconds: info.duration, sizeBytes });
      progress?.({ verifiedParts: index, totalParts: count });
    }
    signal.throwIfAborted();
    await fs.rename(staging, output);
    return { sourcePath: source, durationSeconds: media.duration, cutPoints: cuts, parts };
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    if (fast && !signal.aborted) throw Error(error.message + '. Try accurate cut mode.');
    throw error;
  }
}
module.exports = { validateSplit, planCuts, splitVideo };
