import { spawn } from 'node:child_process';
import { normalizeLabel, type Step } from './contracts.js';
import type { BrowserAdapter, Request, TraceEvent } from './ports.js';

type Rule = NonNullable<Step['visualEvidence']>;
type Finding = NonNullable<TraceEvent['visual']>;
const missing: Finding = { status: 'visual_unavailable' };

// Tesseract TSV level 5 is a word. A weak word cannot be hidden by a high average.
export function compareLine(tsv: string, expected: string, threshold: number): Finding {
  const words: string[] = [];
  let confidence = 100;
  let line: string | undefined;
  for (const row of tsv.split(/\r?\n/)) {
    const columns = row.split('\t');
    if (columns[0] !== '5') continue;
    const value = Number(columns[10]);
    const key = columns.slice(1, 5).join('/');
    if (columns.length !== 12 || !columns[10]?.trim() || !Number.isFinite(value) || value < 0 || value > 100 ||
        !columns[11]?.trim() || (line && line !== key)) return { status: 'visual_uncertain' };
    line = key;
    confidence = Math.min(confidence, Math.floor(value));
    words.push(columns[11]);
  }
  if (!words.length || confidence < threshold) return { status: 'visual_uncertain', confidence: words.length ? confidence : 0 };
  return { status: normalizeLabel(words.join(' ')) === normalizeLabel(expected) ? 'match' : 'visual_conflict', confidence };
}

function recognize(png: Buffer, language: Rule['language'], signal: AbortSignal): Promise<string | null> {
  return new Promise(resolve => {
    const child = spawn('tesseract', ['stdin', 'stdout', '-l', language, '--psm', '7', 'tsv'], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal, timeout: 2500,
      env: { ...process.env, OMP_THREAD_LIMIT: '1' }
    });
    let output = '';
    child.on('error', () => resolve(null));
    child.stdin.on('error', () => { child.kill(); resolve(null); });
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length + chunk.length > 16384) { child.kill(); resolve(null); return; }
      output += chunk;
    });
    child.once('close', code => resolve(code === 0 ? output : null));
    child.stdin.end(png);
  });
}

export async function checkVisual(adapter: BrowserAdapter, req: Request, phase: 'before' | 'after'): Promise<Finding> {
  const rule = req.step.visualEvidence;
  if (!rule || !adapter.capture) return missing;
  try {
    const bytes = await adapter.capture(req, phase);
    if (!bytes || bytes.length < 33 || bytes.length > 49152) return missing;
    const png = Buffer.from(bytes);
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        png.toString('ascii', 12, 16) !== 'IHDR' ||
        png.readUInt32BE(16) > 1536 || png.readUInt32BE(20) > 384) return missing;
    req.signal.throwIfAborted();
    const result = await recognize(png, rule.language, req.signal);
    return result === null ? missing : compareLine(result, rule[phase], rule.minConfidence);
  } catch {
    req.signal.throwIfAborted();
    return missing;
  }
}

export function visualBlock(rule: Rule, finding: Finding) {
  if (finding.status === 'match') return null;
  return rule.mode === 'required' || finding.status === 'visual_conflict' ? finding.status : null;
}
