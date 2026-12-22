import { describe, expect, it } from 'bun:test';
import { extractPatterns } from '../src/eval/extract.ts';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('extractPatterns', () => {
  it('treats $lib imports as supported when runes are sync', () => {
    const root = mkdtempSync(join(tmpdir(), 'svelte-tla-extract-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'row.svelte'),
      `<script>
        import { x } from '$lib/foo';
        let n = $state(0);
        let d = $derived(n + 1);
      </script>`
    );
    const patterns = extractPatterns(root);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]?.classification).toBe('supported');
    expect(patterns[0]?.notes).toContain('$lib import alias only');
  });

  it('marks $app imports as unsupported kit', () => {
    const root = mkdtempSync(join(tmpdir(), 'svelte-tla-extract-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'page.svelte'),
      `<script>
        import { page } from '$app/stores';
        let n = $state(0);
      </script>`
    );
    const patterns = extractPatterns(root);
    expect(patterns[0]?.classification).toBe('unsupported');
    expect(patterns[0]?.notes).toContain('kit');
  });
});
