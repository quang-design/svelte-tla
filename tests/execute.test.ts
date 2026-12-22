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
    const stubs: Record<string, string> = {
      'src/routes/engineer/minesweeper/Minesweeper.svelte': `<script>
        let revealed = $state(false);
      </script>
      <button aria-label={revealed ? 'Row 1 column 1, empty' : 'Row 1 column 1, hidden'} onclick={() => revealed = true}>cell</button>`,
      'src/lib/components/markdown/code-block.svelte': `<pre class="shiki">const x = 1</pre>`,
      'src/lib/components/shared/subscribe.svelte': `<input id="subscribe-email" />`,
      'src/routes/engineer/telescopic/editable-text.svelte': `<script>
        let editing = $state(false);
      </script>
      <button onclick={() => editing = true}>{editing ? 'Done' : 'Edit'}</button>
      {#if editing}<div contenteditable="true">hello world</div>{/if}`,
      'src/routes/engineer/microscopic/text-editor.svelte': `<p>hello</p>`,
      'src/lib/components/layout/status-bar.svelte': `<p>22:00:00</p>`
    };
    for (const [file, stub] of Object.entries(stubs)) {
      writeFileSync(join(namedRoot, file), stub);
    }
    const results = await executeRepo(namedRoot);
    expect(results).toHaveLength(6);
    expect(results.every((result) => result.status === 'executed')).toBe(true);
  });
});
