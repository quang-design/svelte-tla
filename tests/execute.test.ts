import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { executeRepo } from '../src/eval/execute.ts';

describe('executeRepo', () => {
  it('mounts a named quang.design-style file from a local checkout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'svelte-tla-exec-'));
    mkdirSync(join(root, 'src/routes/engineer/telescopic'), { recursive: true });
    writeFileSync(
      join(root, 'src/routes/engineer/telescopic/editable-text.svelte'),
      `<script>
        let { text } = $props();
      </script>
      <p>{text}</p>`
    );
    const namedRoot = join(root, 'quang.design');
    mkdirSync(join(namedRoot, 'src/routes/engineer/minesweeper'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/markdown'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/shared'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/routes/engineer/telescopic'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/routes/engineer/microscopic'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/layout'), { recursive: true });
    const stub = `<script>let { text = 'hello world', initialText = 'hello', title = 't' } = $props();</script><p>{text}{initialText}{title}</p>`;
    for (const file of [
      'src/routes/engineer/minesweeper/Minesweeper.svelte',
      'src/lib/components/markdown/code-block.svelte',
      'src/lib/components/shared/subscribe.svelte',
      'src/routes/engineer/telescopic/editable-text.svelte',
      'src/routes/engineer/microscopic/text-editor.svelte',
      'src/lib/components/layout/status-bar.svelte'
    ]) {
      writeFileSync(join(namedRoot, file), stub);
    }
    const results = await executeRepo(namedRoot);
    expect(results).toHaveLength(6);
    expect(results.every((result) => result.status === 'executed')).toBe(true);
  });
});
