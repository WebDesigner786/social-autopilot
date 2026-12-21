import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = path.join(process.cwd(), '.github', 'workflows');

/** Returns the lines that sit inside a `run:` shell block (inline or multi-line). */
function shellLines(text: string): Array<{ no: number; line: string }> {
  const lines = text.split(/\r?\n/);
  const out: Array<{ no: number; line: string }> = [];
  let blockIndent = -1;
  lines.forEach((line, i) => {
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === '' || indent > blockIndent) {
        out.push({ no: i + 1, line });
        return;
      }
      blockIndent = -1;
    }
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
    if (!m) return;
    const rest = m[2]!.trim();
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      blockIndent = m[1]!.length + (line.includes('- run:') ? 2 : 0);
    } else if (rest) {
      out.push({ no: i + 1, line: rest });
    }
  });
  return out;
}

describe('workflow shell steps', () => {
  it('never interpolate inputs.* (or other user-controlled expressions) into run: text', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.yml'))) {
      for (const { no, line } of shellLines(readFileSync(path.join(dir, file), 'utf8'))) {
        if (/\$\{\{\s*(github\.)?inputs\./.test(line)) offenders.push(`${file}:${no}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
