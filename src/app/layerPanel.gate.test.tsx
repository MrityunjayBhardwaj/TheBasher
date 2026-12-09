// #1894 S2 — the gates that hold the stack panel to the layer contract (docs/LAYER-PANEL-DESIGN.md §4).
//
//   G3 — the panel names no layer kind: what a row shows comes from `layerView`, which reads the
//        declared contract. (layerView.test.ts holds the same gate on layerView.ts itself.)
//   G4 — the panel changes the graph only through a planned edit: its one `dispatchAtomic` call
//        carries a plan's ops, and it builds no op of its own.
//   G5 — a census of every chain declarer: placed in a stack, each draws ONE quiet row (icon, name,
//        the eye exactly when its type has a mute), and the toolbar (▲ ▼ + ⧉ ✕) on that row alone,
//        once selected — with a mix bar matching its declared mix (S3): `own` and `wrap` editable,
//        `none` dimmed.
//   G6 — the order and blend controls live only in the stack panel: no other component writes a
//        mix or a move, or sets an influence, and every component that mounts the panel hands it a
//        lane or a chain.
//
// REF: issue #1894; src/app/StackPanel.tsx; src/app/layerView.ts; src/app/stackEdit.ts.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  __resetRegistryForTests,
  applyOps,
  getNodeType,
  LAYER_LANES,
  listNodeTypes,
} from '../core/dag';
import type { DagState } from '../core/dag/state';
import { useDagStore } from '../core/dag/store';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { StackPanel } from './StackPanel';
import { rowLaneOfType } from './operatorChain';
import { muteParamOf } from './stackEdit';
import type { StackNodeRow } from './stackTree';
import { useSelectionStore } from './stores/selectionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

/** The panel's code, comments stripped, so the gates read code and not the prose about the ban. */
const panelCode = () =>
  readFileSync(join(__dirname, 'StackPanel.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\/.*$/gm, '');

/** Every type a stack row can be: a chain declarer, or a node with a main input. */
const layerKinds = () =>
  listNodeTypes().filter((t) => {
    const def = getNodeType(t);
    return !!def && (def.chain !== undefined || def.mainInput !== undefined);
  });

const chainDeclarers = () => listNodeTypes().filter((t) => getNodeType(t)?.chain !== undefined);

describe('G3 — the panel names no layer kind', () => {
  it('reads no kind flag and quotes no layer type (the list is derived from the registry)', () => {
    const code = panelCode();
    expect(code).not.toMatch(/worldStep/);
    expect(code).not.toMatch(/\.blend\b/); // influence comes from the read model, not the row
    expect(code).not.toMatch(/\bswitch\b/);
    const forbidden = layerKinds().filter((k) => !(k in LAYER_LANES));
    expect(forbidden.length).toBeGreaterThan(10); // a census of nothing would pass anything
    for (const kind of forbidden) {
      expect(code, kind).not.toContain(`'${kind}'`);
      expect(code, kind).not.toContain(`"${kind}"`);
    }
  });
});

describe('G4 — the panel edits the graph only through a plan', () => {
  it('has one dispatchAtomic, carrying a plan’s ops, and builds no op itself', () => {
    const code = panelCode();
    const dispatches = code.match(/\bdispatch\w*\(/g) ?? [];
    expect(dispatches).toEqual(['dispatchAtomic(']);
    expect(code).toMatch(/dispatchAtomic\(plan\.ops,/);
    // The plan comes from the one planner, or from the chain the card was handed.
    expect(code).toMatch(/planStackEdit\(now, output, edit\)/);
    // No op is spelled here: an op literal is `type: 'addNode' | 'connect' | ...`.
    expect(code).not.toMatch(
      /type:\s*'(addNode|removeNode|connect|disconnect|setParam|setMeta|setOutput)'/,
    );
    expect(code).not.toMatch(/\bapplyOps?\(/);
  });
});

describe('G5 — every chain declarer draws one quiet row, and the toolbar when selected', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => useSelectionStore.getState().select(null));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** One node of `type` as the only row of a stack, read as a chain (no wires needed). */
  function placed(type: string): { state: DagState; row: StackNodeRow } {
    const id = `the_${type}`;
    const state = applyOps(buildDefaultDagState(), [
      { type: 'addNode', nodeId: id, nodeType: type, params: {} },
    ]).next;
    const row: StackNodeRow = {
      kind: 'node',
      key: id,
      nodeId: id,
      nodeType: type,
      outputSocket: 'out',
      usedBy: [],
      blend: null,
      boundary: null,
      template: null,
      groups: [],
    };
    return { state, row };
  }

  it('covers every declarer', () => {
    const all = chainDeclarers();
    // Each mix kind is in the census, so no branch of the bar goes unchecked.
    const kinds = new Set(all.map((t) => getNodeType(t)!.chain!.mix.kind));
    expect([...kinds].sort()).toEqual(['none', 'own', 'wrap']);
    expect(all.length).toBeGreaterThanOrEqual(15);
    for (const type of all) {
      const { state, row } = placed(type);
      act(() => useDagStore.getState().hydrate(state));
      const chain = { rows: [row], plan: () => ({ ok: true as const, ops: [] }) };
      act(() =>
        root.render(<StackPanel output={{ node: row.nodeId, socket: 'out' }} chain={chain} />),
      );
      const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
      const k = row.key;
      expect(container.querySelectorAll('[data-testid^="stack-row-"]').length, type).toBe(1);
      expect(q(`stack-icon-${k}`)?.textContent, type).toMatch(/\S/);
      // The eye exactly when the type has a mute: a dead eye is a lying control.
      expect(q(`stack-mute-${k}`) !== null, type).toBe(muteParamOf(getNodeType(type)) !== null);
      // Quiet until selected: no toolbar, no settings.
      expect(q(`stack-toolbar-${k}`), type).toBeNull();
      expect(q('stack-settings'), type).toBeNull();
      act(() => useSelectionStore.getState().select(row.nodeId));
      for (const edit of ['up', 'down', 'add', 'duplicate', 'remove']) {
        expect(q(`stack-${edit}-${k}`), `${type} ${edit}`).not.toBeNull();
      }
      expect(q(`stack-settings-type-${k}`), type).not.toBeNull();
      // The mix bar, as declared: an amount (and the lane's modes) where the layer mixes, a dimmed
      // bar and no amount where it has nothing to mix.
      const mix = getNodeType(type)!.chain!.mix;
      expect(q('stack-mix')?.getAttribute('data-mix'), type).toBe(mix.kind);
      const amount = q('stack-mix-amount') as HTMLInputElement | null;
      if (mix.kind === 'none') {
        expect(amount, type).toBeNull();
        expect(q('stack-mix-none'), type).not.toBeNull();
        expect(q('stack-mix')?.getAttribute('title'), type).toMatch(/\S/);
      } else {
        expect(amount, type).not.toBeNull();
        expect(amount!.readOnly || amount!.disabled, type).toBe(false);
        const lane = rowLaneOfType(type);
        const modes = (lane ? LAYER_LANES[lane]?.modes : undefined) ?? [];
        const select = q('stack-mix-mode') as HTMLSelectElement | null;
        if (modes.length > 0 && mix.kind === 'own') {
          expect(
            [...select!.options].map((o) => o.value),
            type,
          ).toEqual([...modes]);
        } else expect(select, type).toBeNull();
      }
      act(() => useSelectionStore.getState().select(null));
    }
  });
});

/** Every component file under src, comments stripped, by path. */
function components(): Map<string, string> {
  const root = join(__dirname, '..');
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.tsx') && !/\.test\.tsx$|^tmp-/.test(name)) {
        const code = readFileSync(path, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        out.set(relative(root, path), code);
      }
    }
  };
  walk(root);
  return out;
}

describe('G6 — order and blend are the stack panel’s alone', () => {
  const files = components();

  it('reads a real census', () => {
    expect(files.size).toBeGreaterThan(100);
    expect(files.has('app/StackPanel.tsx')).toBe(true);
  });

  it('no other component writes a mix, moves a row, or sets an influence', () => {
    const writers = (re: RegExp) =>
      [...files].filter(([, code]) => re.test(code)).map(([path]) => path);
    expect(writers(/kind:\s*'mix'/)).toEqual(['app/StackPanel.tsx']);
    // Moves are censused across every source file below, where the pose lane's owner lives (#1927).
    expect(writers(/\bsetInfluenceOps\(/)).toEqual([]);
  });

  it('every component that mounts the panel hands it a lane or a chain', () => {
    const mounts: string[] = [];
    for (const [path, code] of files) {
      for (const tag of code.match(/<StackPanel\b[^>]*>/g) ?? []) {
        mounts.push(path);
        expect(tag, path).toMatch(/\b(lane|chain)=/);
      }
    }
    // The three cards that hold it: constraints, data (modifiers and materials), drivers.
    expect(mounts.length).toBeGreaterThanOrEqual(4);
  });
});

// #1988 — one row component, ONE container. Design board 14d split layers into a static list and a
// time-aware pane because a layer's weight was keyed over time; #1958 made weight an ordinary
// channel, so the pose lane is just another lane the stack panel draws (the drawer's Anim Layers tab
// is retired). `LayerRow` is drawn in ONE place — the stack panel — and nothing else draws a layer
// row: a second hand-made row is how the two views drifted before (the retired pane drew its own
// weight and mode, and its weight could not be keyed).
describe('one layer row, one container (#1988)', () => {
  const files = components();

  it('only the stack panel draws a layer as <LayerRow>', () => {
    const drawers = [...files]
      .filter(([, code]) => /<LayerRow\b/.test(code))
      .map(([path]) => path)
      .sort();
    expect(drawers).toEqual(['app/StackPanel.tsx']);
  });

  it('the stack panel draws no layer’s name, badge or eye itself (LayerRow owns them)', () => {
    const code = files.get('app/StackPanel.tsx')!;
    expect(code).not.toMatch(/-badge-\$\{/);
    expect(code).not.toMatch(/view\.muted \? '◌' : '●'/);
  });
});

/** Every non-test source file under src, `.ts` and `.tsx`, comments stripped, by path. */
function sources(): Map<string, string> {
  const root = join(__dirname, '..');
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$|^tmp-|\.d\.ts$/.test(name)) {
        const code = readFileSync(path, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        out.set(relative(root, path), code);
      }
    }
  };
  walk(root);
  return out;
}

// #1927/#1988 — G6 is "one owner of order per lane", not "one file": the stack panel owns row order
// for every lane the inspector draws, the pose lane included (#1988). `animLayersModel` still names a
// `move` — now the agent's pose-layer reorder verb (editPoseLayerStack) — which runs the planner's
// one `move` edit, one undo step. A third place that moves rows is what this reds on.
describe('G6 — one owner of order per lane (#1927)', () => {
  const files = sources();

  it('reads a real census, .ts and .tsx', () => {
    expect(files.size).toBeGreaterThan(500);
    expect(files.has('app/stackEdit.ts')).toBe(true);
  });

  it('only the planner, the stack panel and the Anim Layers model name a move', () => {
    const movers = [...files]
      .filter(([, code]) => /kind:\s*'move'/.test(code))
      .map(([path]) => path)
      .sort();
    expect(movers).toEqual([
      'app/StackPanel.tsx', // the static lanes' owner
      'app/stackEdit.ts', // the planner: where the edit is defined and done
      'timeline/animLayersModel.ts', // the agent's pose-layer reorder verb (#1988)
    ]);
  });
});
