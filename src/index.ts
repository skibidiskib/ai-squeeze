#!/usr/bin/env node

import { spawnSync } from 'child_process';
import { squeeze, stripAnsi } from './squeeze';

const CHARS_PER_TOKEN = 4;
const STDIN_MAX_BYTES = 100 * 1024 * 1024;  // 100 MB hard cap
const STDIN_FIRST_CHUNK_TIMEOUT_MS = 60_000; // abort if stdin is silent for 60 s before producing any data

function printUsage(): void {
  console.log(`
ai-squeeze — compress verbose CLI output for AI coding assistants

Usage:
  squeeze <command>              Run command and compress output
  <command> | squeeze            Pipe mode (read from stdin)
  squeeze --threshold 30 <cmd>  Set minimum lines before compression (default: 20)
  squeeze --type typescript <cmd> Force output type detection
  squeeze --stats-only <cmd>    Show only compression stats, not output
  squeeze --help                Show this help

Examples:
  squeeze "npm run build 2>&1"
  squeeze "npx jest --verbose"
  git log --oneline -100 | squeeze
  squeeze "npx tsc --noEmit 2>&1"

Detected output types:
  typescript-errors    TSxxxx compiler errors
  eslint-errors        ESLint problem summaries
  test-results         Jest, Vitest, Mocha output
  npm-install          npm/pnpm/yarn install logs
  stack-trace          Error + stack frames
  git-log              Commit history
  json-blob            Large JSON payloads
  generic              Fallback: dedup + head/tail
`);
}

function formatStats(
  type: string,
  originalLines: number,
  compressedLines: number,
  originalChars: number,
  compressedChars: number
): string {
  const savedChars = originalChars - compressedChars;
  const savedTokens = Math.round(savedChars / CHARS_PER_TOKEN);
  const pct = originalChars > 0 ? Math.round((savedChars / originalChars) * 100) : 0;

  if (savedTokens <= 0) return '';
  return `\n-- squeezed [${type}]: ${originalLines} -> ${compressedLines} lines | ~${savedTokens.toLocaleString()} tokens saved (${pct}%) --`;
}

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    let bytes = 0;
    let truncated = false;
    process.stdin.setEncoding('utf-8');

    // Only guard the period before the first chunk. Once data starts flowing
    // we trust the upstream — a slow tsc/build can be silent for minutes
    // between block-buffered flushes, which is normal.
    const firstChunkTimer = setTimeout(() => {
      process.stdin.removeAllListeners();
      reject(new Error(`stdin silent for ${STDIN_FIRST_CHUNK_TIMEOUT_MS / 1000}s — aborting`));
    }, STDIN_FIRST_CHUNK_TIMEOUT_MS);

    process.stdin.on('data', (chunk: string) => {
      clearTimeout(firstChunkTimer);
      if (truncated) return;
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > STDIN_MAX_BYTES) {
        truncated = true;
        process.stdin.removeAllListeners('data');
        process.stdin.pause();
        process.stderr.write(`squeeze: input exceeded ${STDIN_MAX_BYTES} bytes — truncating\n`);
        resolve(data);
        return;
      }
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(firstChunkTimer);
      resolve(data);
    });
    process.stdin.on('error', (err: Error) => {
      clearTimeout(firstChunkTimer);
      reject(err);
    });
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  // Parse flags
  let threshold: number | undefined;
  let forceType: string | undefined;
  let statsOnly = false;
  const commandParts: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--threshold' && args[i + 1]) {
      threshold = parseInt(args[++i]);
    } else if (args[i] === '--type' && args[i + 1]) {
      forceType = args[++i];
    } else if (args[i] === '--stats-only') {
      statsOnly = true;
    } else {
      commandParts.push(args[i]);
    }
  }

  let rawOutput: string;
  let exitCode = 0;

  if (commandParts.length > 0) {
    // Command mode: squeeze "some command" (check first, works regardless of TTY)
    const command = commandParts.join(' ');
    const child = spawnSync('sh', ['-c', command], {
      encoding: 'utf-8',
      stdio: ['inherit', 'pipe', 'pipe'],
      maxBuffer: 50 * 1024 * 1024,
    });
    rawOutput = (child.stdout || '') + (child.stderr || '');
    exitCode = child.status ?? 1;
  } else if (!process.stdin.isTTY) {
    // Pipe mode: command | squeeze
    rawOutput = await readStdin();
  } else {
    printUsage();
    process.exit(0);
    return;
  }

  // Strip ANSI codes for cleaner processing
  const cleaned = stripAnsi(rawOutput);

  // Override threshold via flag (modify behavior by pre-checking)
  if (threshold && cleaned.split('\n').length <= threshold) {
    process.stdout.write(rawOutput);
    process.exit(exitCode);
    return;
  }

  const squeezed = squeeze(cleaned, forceType as any);

  if (statsOnly) {
    const stats = formatStats(squeezed.type, squeezed.originalLines, squeezed.compressedLines, squeezed.originalChars, squeezed.compressedChars);
    if (stats) console.log(stats);
  } else {
    process.stdout.write(squeezed.compressed);
    const stats = formatStats(squeezed.type, squeezed.originalLines, squeezed.compressedLines, squeezed.originalChars, squeezed.compressedChars);
    if (stats) console.error(stats);
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('squeeze error:', err.message);
  process.exit(1);
});
