// The documents show versions and hashes as placeholders (`utfpack@<version>`, `sha384-…`):
// the real values change with every release and come from `utfpack --version` and `utfpack sri`.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

function markdownFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

const files = ['README.md', ...markdownFiles('docs'), ...markdownFiles('skills')];

describe('documents carry no release-specific values', () => {
  test.each(files)('%s', (file) => {
    const text = readFileSync(join(root, file), 'utf8');
    const lines = text.split('\n');
    const hits = lines.flatMap((line, index) => {
      const found = [
        ...line.matchAll(/utfpack@\d+\.\d+\.\d+/g),
        ...line.matchAll(/sha(?:256|384|512)-[A-Za-z0-9+/]{20,}/g),
      ];
      return found.map((match) => `${relative(root, join(root, file))}:${index + 1}: ${match[0]}`);
    });
    expect(hits).toEqual([]);
  });
});
