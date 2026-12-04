const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { toolsDir } = require('../../paths');
const { clipFile, isClip, prefix } = require('../../workflow/clip-library');
function binary(name, variable) {
  const local = path.join(toolsDir, `${name}.exe`);
  return process.env[variable] || (fs.existsSync(local) ? local : name);
}
function validateVideo(step) {
  if (!isClip(step.url) || !step.directory) {
    const url = new URL(step.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Video URL requires http/https without credentials');
  }
  if (step.directory !== undefined && (typeof step.directory !== 'string' || !step.directory.trim() || !path.isAbsolute(step.directory))) throw new Error('Video directory must be an absolute path');
  if (step.quality !== undefined && step.quality !== 'best' && ![360, 480, 720, 1080, 1440, 2160].includes(Number(step.quality))) throw new Error('Invalid video quality');
  if (step.language !== undefined && (typeof step.language !== 'string' || !/^(auto|[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*)$/.test(step.language))) throw new Error('Invalid audio language (use vi, en, ja, zh, ko or auto)');
  if (step.downloadTimeoutMs !== undefined && (!Number.isInteger(Number(step.downloadTimeoutMs)) || Number(step.downloadTimeoutMs) < 1000 || Number(step.downloadTimeoutMs) > 7200000)) throw new Error('Invalid downloadTimeoutMs (1000-7200000)');
}
function run(command, args, { signal, limit = 4 * 1024 * 1024, cwd, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Video operation cancelled or timed out'));
    const child = spawn(command, args, { windowsHide: true, shell: false, cwd });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    let stdout = '', stderr = '', failure;
    const kill = () => {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
        killer.on('close', code => { if (code !== 0 && child.exitCode === null) child.kill(); });
      } else child.kill('SIGKILL');
    };
    const abort = () => { failure = new Error('Video operation cancelled or timed out'); kill(); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (onProgress) {
        const lines = stdout.split('\n');
        stdout = lines.pop();
        for (const line of lines) {
          const match = /^out_time_us=(\d+)/.exec(line);
          if (match) onProgress({ processedSeconds: Number(match[1]) / 1000000 });
        }
      }
      if (stdout.length > limit && !failure) { failure = new Error('Video tool output too large'); kill(); }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
    child.on('error', error => { failure = new Error(`Cannot run ${path.basename(command)}: ${error.message}. Run npm run setup:video or set YTDLP_PATH / FFMPEG_PATH.`); });
    child.on('close', code => {
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`${path.basename(command)} failed (${code}): ${stderr}`));
      else resolve(stdout.trim());
    });
  });
}
const baseArgs = ['--js-runtimes', `node:${process.execPath}`, '--encoding', 'utf-8', '--ignore-config', '--no-playlist', '--no-progress', '--no-warnings', '--windows-filenames'];
const outputArgs = ['--merge-output-format', 'mp4', '--output', '%(title).150B.%(ext)s'];
async function metadata(url, signal, options = []) {
  const raw = await run(binary('yt-dlp', 'YTDLP_PATH'), [...baseArgs, ...options, '--simulate', '--dump-single-json', '--', url], { signal });
  const info = JSON.parse(raw);
  if (!info.id || !info.title || info.entries || info.is_live) throw new Error('URL must resolve to one non-live video with a title and ID');
  const video = { id: String(info.id), title: String(info.title), url: info.webpage_url || url, duration: info.duration ?? null };
  return { video, filename: info.requested_downloads?.[0]?.filename };
}
async function inspectVideo(url, signal) {
  validateVideo({ url });
  return (await metadata(url, AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]))).video;
}
function videoOptions(step = {}) {
  return { quality: String(step.quality ?? 1080), language: step.language ?? 'vi' };
}
function transferArgs(value = process.env.YTDLP_CONCURRENT_FRAGMENTS) {
  const fragments = value?.trim() || '4';
  if (!/^[1-8]$/.test(fragments)) throw new Error('YTDLP_CONCURRENT_FRAGMENTS must be an integer from 1 to 8');
  return ['--concurrent-fragments', fragments, '--abort-on-unavailable-fragments'];
}
function selectionArgs(step = {}) {
  const { quality, language } = videoOptions(step);
  const audio = language === 'auto' ? 'ba' : `(ba[language^=${language}]/ba)`;
  const combined = language === 'auto' ? 'b' : `b[language^=${language}]/b`;
  // res uses the short edge for portrait videos. Prefer <= target, then the
  // smallest higher source if no lower source exists; never upscale/transcode.
  return ['--format', `bv+${audio}/${combined}/bv`, '--format-sort-force', '--format-sort',
    `${quality === 'best' ? 'res' : `res:${quality}`},fps,vbr,abr,tbr,vcodec,acodec`];
}
function* videoDestinations(name, directory) {
  const { name: stem, ext } = path.parse(name);
  for (let suffix = 1; suffix < 10000; suffix++) {
    yield path.join(directory, stem + (suffix === 1 ? '' : ' (' + suffix + ')') + ext);
  }
  throw new Error('Too many files with the same video title');
}
async function availableDestination(name, directory) {
  for (const destination of videoDestinations(name, directory)) {
    try { await fs.promises.lstat(destination); }
    catch (error) {
      if (error.code === 'ENOENT') return destination;
      throw error;
    }
  }
}
async function publishVideo(source, directory) {
  for (const destination of videoDestinations(path.basename(source), directory)) {
    try {
      // Same filesystem: link publishes the complete file atomically and never overwrites.
      await fs.promises.link(source, destination);
      return destination;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}
async function probeVideo(filePath, ffmpeg, signal) {
  const siblingProbe = path.isAbsolute(ffmpeg) ? path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : '';
  const probe = process.env.FFPROBE_PATH || (siblingProbe && fs.existsSync(siblingProbe) ? siblingProbe : binary('ffprobe', 'FFPROBE_PATH'));
  const media = JSON.parse(await run(probe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', filePath], { signal }));
  const video = media.streams?.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = media.streams?.find(stream => stream.codec_type === 'audio');
  const duration = Number(media.format?.duration);
  if (!video || !(duration > 0)) throw new Error('File is not a complete readable video');
  signal.throwIfAborted();
  const [numerator, denominator = 1] = String(video.avg_frame_rate || '0/1').split('/').map(Number);
  return { audioLanguage: audio?.tags?.language || null, duration, verified: true, width: video.width, height: video.height,
    fps: denominator ? numerator / denominator : 0, videoCodec: video.codec_name, audioCodec: audio?.codec_name || null,
    bitrate: Number(media.format?.bit_rate) || null };
}
async function downloadVideo(step, signal, confirm) {
  validateVideo(step);
  if (!step.directory) throw new Error('Video download requires directory');
  const withTimeout = () => AbortSignal.any([AbortSignal.timeout(Number(step.downloadTimeoutMs || 1800000)), ...(signal ? [signal] : [])]);
  let combined = withTimeout();
  const ffmpeg = binary('ffmpeg', 'FFMPEG_PATH');
  if (isClip(step.url)) {
    const name = step.url.slice(prefix.length);
    const filePath = clipFile(step.directory, name);
    const info = await probeVideo(filePath, ffmpeg, combined);
    const bytes = fs.statSync(filePath).size;
    return { ...info, id: name, title: path.parse(name).name, filePath, name, bytes, reused: true };
  }
  const transfer = transferArgs();
  await run(ffmpeg, ['-version'], { signal: combined });
  const format = selectionArgs(step);
  const { video: info, filename } = await metadata(step.url, combined, confirm ? [...format, ...outputArgs] : []);
  const directory = path.resolve(step.directory);
  let destination;
  if (confirm) {
    if (!filename || path.basename(filename) !== filename || filename === '.' || filename === '..') throw new Error('Could not determine the video filename');
    destination = await availableDestination(filename, directory);
    combined.throwIfAborted();
    await confirm({ name: path.basename(destination), filePath: destination });
    combined = withTimeout();
  }
  combined.throwIfAborted();
  await fs.promises.mkdir(directory, { recursive: true });
  const staging = await fs.promises.mkdtemp(path.join(directory, '.video-download-'));
  try {
    const output = await run(binary('yt-dlp', 'YTDLP_PATH'), [...baseArgs,
      '--no-simulate', '--no-overwrites', ...(fs.existsSync(ffmpeg) ? ['--ffmpeg-location', ffmpeg] : []),
      ...transfer, ...format, ...outputArgs, '--paths', staging,
      '--print', 'after_move:%(filepath)j', '--', step.url], { signal: combined });
    const stagedPath = path.resolve(JSON.parse(output));
    const relative = path.relative(staging, stagedPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Downloaded path is outside staging directory');
    const stat = await fs.promises.stat(stagedPath);
    if (!stat.isFile() || !stat.size) throw new Error('Downloaded file is missing or empty');
    if (/\.(part|ytdl|tmp)$/i.test(stagedPath)) throw new Error('Download did not produce a final media file');
    const media = await probeVideo(stagedPath, ffmpeg, combined);
    combined.throwIfAborted();
    if (destination) {
      if (path.basename(stagedPath) !== filename) throw new Error('Video filename changed after confirmation');
      await fs.promises.link(stagedPath, destination);
    }
    const filePath = destination || await publishVideo(stagedPath, directory);
    return { ...info, ...media, downloadOptions: videoOptions(step), filePath, name: path.basename(filePath), bytes: stat.size };
  } finally {
    // Only remove the unique working directory created for this invocation.
    if (path.dirname(staging) !== directory || !path.basename(staging).startsWith('.video-download-')) throw new Error('Unexpected video staging directory');
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
}
module.exports = { baseArgs, binary, probeVideo, validateVideo, inspectVideo, downloadVideo, run, selectionArgs, videoOptions, publishVideo, transferArgs };
