// ai-squeeze — smart output compression for AI coding assistants

export type OutputType =
  | 'typescript-errors'
  | 'eslint-errors'
  | 'test-results'
  | 'npm-install'
  | 'stack-trace'
  | 'git-log'
  | 'json-blob'
  | 'generic';

export interface SqueezeResult {
  compressed: string;
  type: OutputType;
  originalLines: number;
  compressedLines: number;
  originalChars: number;
  compressedChars: number;
}

const THRESHOLD = 20;
const HEAD_LINES = 10;
const TAIL_LINES = 10;

// ── Detection ──────────────────────────────────────────────

export function detectType(output: string): OutputType {
  // TypeScript compiler errors
  if (/error TS\d+/m.test(output) || /\.tsx?\(\d+,\d+\):\s*error/m.test(output)) {
    return 'typescript-errors';
  }

  // ESLint summary
  if (/\d+ problems? \(\d+ errors?, \d+ warnings?\)/m.test(output)) {
    return 'eslint-errors';
  }

  // Test results (Jest, Vitest, Mocha, tap, etc.)
  if (
    (/Tests?:\s+\d+/m.test(output) && /(?:passed|failed|skipped)/mi.test(output)) ||
    (/(?:PASS|FAIL)\s+\S+/m.test(output) && /Test Suites?:/m.test(output)) ||
    (output.split('\n').filter(l => /^\s*[✓✗✕●]\s/.test(l)).length > 5)
  ) {
    return 'test-results';
  }

  // npm/pnpm/yarn install
  if (/added \d+ packages?/m.test(output) || /(?:npm|pnpm|yarn) warn/mi.test(output)) {
    return 'npm-install';
  }

  // Stack trace
  if (/(?:Error|Exception|TypeError|ReferenceError|SyntaxError):/.test(output)) {
    const atLines = output.split('\n').filter(l => /^\s+at\s/.test(l));
    if (atLines.length >= 3) return 'stack-trace';
  }

  // Git log (many lines starting with short hash)
  const lines = output.split('\n');
  const hashLines = lines.filter(l => /^[a-f0-9]{7,12}\s/.test(l));
  if (hashLines.length > 10) return 'git-log';

  // Large JSON
  const trimmed = output.trim();
  if (trimmed.length > 500 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      JSON.parse(trimmed);
      return 'json-blob';
    } catch {}
  }

  return 'generic';
}

// ── Compressors ────────────────────────────────────────────

function compressTypescriptErrors(output: string): string {
  const lines = output.split('\n');
  const errorPattern = /^(.+?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/;
  const errors: { file: string; line: number; code: string; message: string }[] = [];
  const nonErrorLines: string[] = [];

  for (const line of lines) {
    const match = line.match(errorPattern);
    if (match) {
      errors.push({ file: match[1], line: parseInt(match[2]), code: match[4], message: match[5] });
    } else if (line.trim()) {
      nonErrorLines.push(line);
    }
  }

  if (errors.length === 0) return output;

  const files = new Set(errors.map(e => e.file));
  const byCode = new Map<string, number>();
  for (const e of errors) {
    byCode.set(e.code, (byCode.get(e.code) || 0) + 1);
  }

  const sorted = [...byCode.entries()].sort((a, b) => b[1] - a[1]);
  const result: string[] = [];

  result.push(`TypeScript: ${errors.length} errors in ${files.size} files`);
  result.push('');
  result.push('By error code:');
  for (const [code, count] of sorted.slice(0, 5)) {
    result.push(`  ${code}: ${count} occurrences`);
  }
  if (sorted.length > 5) {
    result.push(`  ... and ${sorted.length - 5} more error types`);
  }

  result.push('');
  result.push('First errors:');
  const shown = new Set<string>();
  for (const e of errors) {
    const key = `${e.code}:${e.message}`;
    if (shown.has(key)) continue;
    shown.add(key);
    result.push(`  ${e.file}:${e.line} ${e.code}: ${e.message}`);
    if (shown.size >= 5) break;
  }

  // Preserve the summary line if present (e.g. "Found X errors")
  const summaryLine = nonErrorLines.find(l => /Found \d+ error/i.test(l));
  if (summaryLine) {
    result.push('');
    result.push(summaryLine);
  }

  return result.join('\n');
}

function compressEslintErrors(output: string): string {
  const lines = output.split('\n');
  const summaryMatch = output.match(/(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/);
  const filePattern = /^(\/\S+|\.\/\S+|\S+\.\w+)$/;
  const errorPattern = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}(\S+)$/;

  const byRule = new Map<string, number>();
  const errorSamples: { file: string; line: number; severity: string; message: string; rule: string }[] = [];
  let currentFile = '';

  for (const line of lines) {
    if (filePattern.test(line.trim())) {
      currentFile = line.trim();
      continue;
    }
    const match = line.match(errorPattern);
    if (match) {
      const rule = match[5];
      byRule.set(rule, (byRule.get(rule) || 0) + 1);
      if (errorSamples.length < 5) {
        errorSamples.push({
          file: currentFile,
          line: parseInt(match[1]),
          severity: match[3],
          message: match[4],
          rule,
        });
      }
    }
  }

  const result: string[] = [];

  if (summaryMatch) {
    result.push(`ESLint: ${summaryMatch[1]} problems (${summaryMatch[2]} errors, ${summaryMatch[3]} warnings)`);
  }

  if (byRule.size > 0) {
    result.push('');
    result.push('By rule:');
    const sorted = [...byRule.entries()].sort((a, b) => b[1] - a[1]);
    for (const [rule, count] of sorted.slice(0, 5)) {
      result.push(`  ${rule}: ${count}`);
    }
    if (sorted.length > 5) {
      result.push(`  ... and ${sorted.length - 5} more rules`);
    }
  }

  if (errorSamples.length > 0) {
    result.push('');
    result.push('Samples:');
    for (const e of errorSamples) {
      result.push(`  ${e.file}:${e.line} [${e.severity}] ${e.message} (${e.rule})`);
    }
  }

  return result.join('\n');
}

function compressTestResults(output: string): string {
  const lines = output.split('\n');
  const result: string[] = [];

  // Extract summary lines
  const summaryLines = lines.filter(
    l =>
      /Test Suites?:/i.test(l) ||
      /Tests?:/i.test(l) ||
      /Snapshots?:/i.test(l) ||
      /Time:/i.test(l) ||
      /^Ran \d+ tests?/i.test(l)
  );

  // Extract FAIL blocks
  const failBlocks: string[] = [];
  let inFailBlock = false;
  let currentBlock: string[] = [];

  for (const line of lines) {
    if (/^\s*(?:FAIL|✗|✕|●)\s/.test(line) || /^\s*✕\s/.test(line)) {
      if (currentBlock.length > 0) failBlocks.push(currentBlock.join('\n'));
      currentBlock = [line];
      inFailBlock = true;
    } else if (inFailBlock) {
      if (line.trim() === '' && currentBlock.length > 3) {
        failBlocks.push(currentBlock.join('\n'));
        currentBlock = [];
        inFailBlock = false;
      } else if (/^\s*(?:PASS|FAIL|✓|✗|✕|●)\s/.test(line)) {
        failBlocks.push(currentBlock.join('\n'));
        if (/(?:FAIL|✗|✕)/.test(line)) {
          currentBlock = [line];
        } else {
          currentBlock = [];
          inFailBlock = false;
        }
      } else {
        currentBlock.push(line);
      }
    }
  }
  if (inFailBlock && currentBlock.length > 0) {
    failBlocks.push(currentBlock.join('\n'));
  }

  // Extract error messages (Expected/Received, AssertionError, etc.)
  const errorLines = lines.filter(
    l =>
      /Expected:/.test(l) ||
      /Received:/.test(l) ||
      /AssertionError/.test(l) ||
      /thrown:/.test(l) ||
      /Error:/.test(l)
  );

  // Build compressed output
  if (summaryLines.length > 0) {
    result.push(...summaryLines.map(l => l.trim()));
  }

  const passCount = lines.filter(l => /^\s*(?:PASS|✓)\s/.test(l)).length;
  const failCount = lines.filter(l => /^\s*(?:FAIL|✗|✕)\s/.test(l)).length;

  if (summaryLines.length === 0 && (passCount > 0 || failCount > 0)) {
    result.push(`Results: ${passCount} passed, ${failCount} failed`);
  }

  if (failBlocks.length > 0) {
    result.push('');
    result.push('FAILURES:');
    for (const block of failBlocks.slice(0, 5)) {
      const blockLines = block.split('\n').slice(0, 6);
      result.push(blockLines.join('\n'));
      result.push('');
    }
    if (failBlocks.length > 5) {
      result.push(`... and ${failBlocks.length - 5} more failures`);
    }
  } else if (errorLines.length > 0) {
    result.push('');
    result.push('Errors:');
    result.push(...errorLines.slice(0, 5).map(l => '  ' + l.trim()));
  }

  return result.join('\n');
}

function compressNpmInstall(output: string): string {
  const lines = output.split('\n');
  const result: string[] = [];

  // Find the summary line
  const summaryLine = lines.find(l => /added \d+ packages?/i.test(l));
  if (summaryLine) result.push(summaryLine.trim());

  // Count and summarize warnings
  const warnings = lines.filter(l => /npm warn|pnpm warn|yarn warn/i.test(l));
  const deprecations = warnings.filter(l => /deprecated/i.test(l));
  const vulnerabilities = lines.find(l => /\d+ vulnerabilit/i.test(l));

  if (deprecations.length > 0) {
    result.push(`${deprecations.length} deprecation warning(s)`);
  }
  if (warnings.length - deprecations.length > 0) {
    result.push(`${warnings.length - deprecations.length} other warning(s)`);
  }
  if (vulnerabilities) {
    result.push(vulnerabilities.trim());
  }

  // Fund notice
  const fundLine = lines.find(l => /\d+ packages? are looking for funding/i.test(l));
  if (fundLine) result.push(fundLine.trim());

  return result.join('\n') || 'npm install completed (no summary found)';
}

function compressStackTrace(output: string): string {
  const lines = output.split('\n');
  const result: string[] = [];

  // Find error message
  const errorIdx = lines.findIndex(l =>
    /(?:Error|Exception|TypeError|ReferenceError|SyntaxError):/.test(l)
  );

  if (errorIdx === -1) return output;

  // Include lines before the error (context)
  const contextStart = Math.max(0, errorIdx - 2);
  for (let i = contextStart; i <= errorIdx; i++) {
    result.push(lines[i]);
  }

  // Separate "at" lines into user code vs node_modules
  const atLines = lines.slice(errorIdx + 1).filter(l => /^\s+at\s/.test(l));
  const userFrames = atLines.filter(l => !l.includes('node_modules') && !l.includes('internal/'));
  const libFrames = atLines.filter(l => l.includes('node_modules') || l.includes('internal/'));

  // Show user frames (max 5)
  for (const frame of userFrames.slice(0, 5)) {
    result.push(frame);
  }
  if (userFrames.length > 5) {
    result.push(`    ... ${userFrames.length - 5} more user frames`);
  }

  // Summarize library frames
  if (libFrames.length > 0) {
    result.push(`    ... ${libFrames.length} library/internal frames`);
  }

  // Include any lines after the stack trace (e.g. "Caused by:")
  const afterStack = lines.slice(errorIdx + 1).filter(l => !/^\s+at\s/.test(l) && l.trim());
  if (afterStack.length > 0) {
    result.push('');
    for (const line of afterStack.slice(0, 3)) {
      result.push(line);
    }
  }

  return result.join('\n');
}

function compressGitLog(output: string): string {
  const lines = output.split('\n').filter(l => l.trim());
  const total = lines.length;

  if (total <= THRESHOLD) return output;

  const result: string[] = [];
  result.push(`Git log: ${total} entries`);
  result.push('');
  result.push('Recent:');
  for (const line of lines.slice(0, 10)) {
    result.push('  ' + line);
  }

  if (total > 15) {
    result.push(`  ... ${total - 15} more commits ...`);
    result.push('');
    result.push('Oldest shown:');
    for (const line of lines.slice(-5)) {
      result.push('  ' + line);
    }
  }

  return result.join('\n');
}

function compressJson(output: string): string {
  const trimmed = output.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return output;
  }

  const result: string[] = [];

  if (Array.isArray(parsed)) {
    result.push(`JSON array: ${parsed.length} items`);

    if (parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
      const keys = Object.keys(parsed[0]);
      result.push(`Schema: { ${keys.join(', ')} }`);
      result.push('');
      result.push('First 2 items:');
      for (const item of parsed.slice(0, 2)) {
        result.push(JSON.stringify(item, null, 2).split('\n').map(l => '  ' + l).join('\n'));
      }
    }
  } else if (typeof parsed === 'object' && parsed !== null) {
    const keys = Object.keys(parsed as Record<string, unknown>);
    result.push(`JSON object: ${keys.length} keys`);
    result.push(`Keys: ${keys.join(', ')}`);

    // Show truncated preview
    const preview = JSON.stringify(parsed, null, 2);
    const previewLines = preview.split('\n');
    if (previewLines.length > THRESHOLD) {
      result.push('');
      result.push('Preview (truncated):');
      result.push(...previewLines.slice(0, 15).map(l => '  ' + l));
      result.push(`  ... ${previewLines.length - 15} more lines`);
    }
  }

  return result.join('\n');
}

function compressGeneric(output: string): string {
  const lines = output.split('\n');

  // Step 1: Deduplicate consecutive identical lines
  const deduped: { line: string; count: number }[] = [];
  for (const line of lines) {
    const last = deduped[deduped.length - 1];
    if (last && last.line === line) {
      last.count++;
    } else {
      deduped.push({ line, count: 1 });
    }
  }

  const dedupedLines: string[] = [];
  for (const { line, count } of deduped) {
    if (count > 2) {
      dedupedLines.push(`${line}  (x${count})`);
    } else if (count === 2) {
      dedupedLines.push(line);
      dedupedLines.push(line);
    } else {
      dedupedLines.push(line);
    }
  }

  // Step 2: If dedup brought it under threshold, return
  if (dedupedLines.length <= THRESHOLD + 5) {
    return dedupedLines.join('\n');
  }

  // Step 3: Head + tail
  const head = dedupedLines.slice(0, HEAD_LINES);
  const tail = dedupedLines.slice(-TAIL_LINES);
  const omitted = dedupedLines.length - HEAD_LINES - TAIL_LINES;

  return [
    ...head,
    '',
    `--- ${omitted} lines omitted (${dedupedLines.length} total) ---`,
    '',
    ...tail,
  ].join('\n');
}

// ── Main ───────────────────────────────────────────────────

const compressors: Record<OutputType, (output: string) => string> = {
  'typescript-errors': compressTypescriptErrors,
  'eslint-errors': compressEslintErrors,
  'test-results': compressTestResults,
  'npm-install': compressNpmInstall,
  'stack-trace': compressStackTrace,
  'git-log': compressGitLog,
  'json-blob': compressJson,
  generic: compressGeneric,
};

export function squeeze(output: string, forceType?: OutputType): SqueezeResult {
  const lines = output.split('\n');

  // Don't compress short output
  if (lines.length <= THRESHOLD) {
    return {
      compressed: output,
      type: 'generic',
      originalLines: lines.length,
      compressedLines: lines.length,
      originalChars: output.length,
      compressedChars: output.length,
    };
  }

  const type = forceType || detectType(output);
  const compressed = compressors[type](output);

  return {
    compressed,
    type,
    originalLines: lines.length,
    compressedLines: compressed.split('\n').length,
    originalChars: output.length,
    compressedChars: compressed.length,
  };
}

// Strip ANSI escape codes
export function stripAnsi(str: string): string {
  return str
    .replace(/\x1B\[[0-9;?]*[a-zA-Z]/g, '')  // CSI sequences (including ?-prefixed like show/hide cursor)
    .replace(/\x1B\].*?\x07/g, '')             // OSC sequences
    .replace(/\x1B[()][AB012]/g, '')           // Character set selection
    .replace(/\r/g, '');                        // Carriage returns from progress bars
}
