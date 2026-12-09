// #1817 — the stack panel on the mockup's Crate scene, rendered and clicked: every edit from #1816
// goes through it, a refused one says why, and the tree reads as the mockup does.

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, applyOps } from '../core/dag';
import type { DagState } from '../core/dag/state';
import { useDagStore } from '../core/dag/store';
import type { NodeRef } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { buildCrateMockup, type CrateMockup } from '../test-utils/crateMockup';
import { influenceOf } from '../core/dag/chainEdit';
import { StackPanel } from './StackPanel';
import { useSelectionStore } from './stores/selectionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

let container: HTMLDivElement;
let root: Root;
let m: CrateMockup;
const dag = () => useDagStore.getState().state;
const el = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = (id: string) => {
  const target = el(id);
  if (!target) throw new Error(`no ${id} on the panel`);
  act(() => target.click());
};

/** Selects a node, as a click on its row does: the row's toolbar and settings follow it. */
const pick = (nodeId: string) => act(() => useSelectionStore.getState().select(nodeId));

function show(output: NodeRef, state: DagState = m.state) {
  act(() => useDagStore.getState().hydrate(state));
  act(() => root.render(<StackPanel output={output} testIdPrefix="s" />));
}

beforeEach(() => {
  m = buildCrateMockup(buildDefaultDagState());
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => useSelectionStore.getState().select(null));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('reading the Crate', () => {
  it('draws both lanes, the blend, its routes and the shared Follow Path once in full', () => {
    show(m.crate);
    for (const id of ['mirror', 'array', 'bevel', 'blend', 'aimA', 'aimB', 'follow', m.lag]) {
      expect(el(`s-row-${id}`), id).not.toBeNull();
    }
    pick('blend');
    expect(el('s-settings-type-blend')?.textContent).toContain('3 inputs');
    expect(el('s-overridden-blend-factor')?.textContent).toBe('factor 0.5 → overridden by input');
    pick(m.lag);
    expect(el(`s-settings-type-${m.lag}`)?.textContent).toContain('3 instances');
    expect(el('s-same-blend:bMatrix/follow')?.textContent).toContain('Follow Path = same node');
  });

  it('a closed group still says how many rows it holds', () => {
    show(m.crate);
    click('s-toggle-blend:aMatrix');
    expect(el('s-row-follow')).toBeNull();
    expect(el('s-count-blend:aMatrix')?.textContent).toMatch(/· 6 nodes/);
  });

  it('a "same as" row opens what the full row sits in, and selects it', () => {
    show(m.crate);
    click('s-toggle-blend:aMatrix');
    click('s-jump-blend:bMatrix/follow');
    expect(el('s-row-follow')).not.toBeNull();
    expect(useSelectionStore.getState().selectedNodeId).toBe('follow');
  });

  it('a blended step reads as one row with its influence', () => {
    show(m.barrel);
    // Quiet: the row says only what is not its default. The step's own settings edit it.
    expect(el('s-badge-barrelAim')?.textContent).toBe('0.5');
    expect(el('s-row-barrelAim_influence_out')).toBeNull();
  });

  it('a template opens in place and says that an edit inside reaches every instance', () => {
    show(m.crate);
    expect(el(`s-template-notice-${m.lag}`)).toBeNull();
    click(`s-toggle-${m.lag}:inside`);
    expect(el(`s-template-notice-${m.lag}`)?.textContent).toContain('all 3 instances');
  });
});

describe('what the stack reaches through a name', () => {
  it('shows it without its edits, and "go to" opens the object it belongs to', () => {
    show(m.crate);
    const rail = (dag().nodes.follow.params as { curve: string }).curve;
    const curve = (dag().nodes[rail].inputs.data as NodeRef).node;
    const railRow = container.querySelector(`[data-row-key="${rail}"]`) as HTMLElement;
    const curveRow = container.querySelector(`[data-row-key="${curve}"]`) as HTMLElement;
    expect(railRow.getAttribute('draggable')).toBe('false');
    pick(curve); // selected, and still no edits: it is edited on its own object
    expect(curveRow.querySelector('[data-testid^="s-remove-"]')).toBeNull();
    expect(curveRow.querySelector('[data-testid^="s-up-"]')).toBeNull();
    const goTo = railRow.querySelector('[data-testid^="s-goto-"]') as HTMLElement;
    act(() => goTo.click());
    expect(useSelectionStore.getState().selectedNodeId).toBe(rail);
    // What the Crate owns keeps its edits.
    pick('mirror');
    expect(el('s-row-mirror')?.querySelector('[data-testid="s-remove-mirror"]')).not.toBeNull();
  });
});

describe('editing through the panel', () => {
  it('mute writes the bypass, and the button says so', () => {
    show(m.crate);
    click('s-mute-mirror');
    expect((dag().nodes.mirror.params as { muted?: boolean }).muted).toBe(true);
    expect(el('s-mute-mirror')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a refused edit says why and changes nothing', () => {
    show(m.crate);
    const before = dag();
    pick('follow');
    click('s-remove-follow');
    expect(el('s-notice')?.textContent).toMatch(/also read by aimB/);
    expect(dag()).toBe(before);
  });

  // Last applied on top (2026-11-22): the data lane reads Mirror, Array, Bevel, Box top to bottom.
  it('a run reads last-applied on top, and its ends cannot move past themselves', () => {
    show(m.crate);
    const rows = [...container.querySelectorAll('[data-testid^="s-row-"]')].map((e) =>
      e.getAttribute('data-testid')!.slice('s-row-'.length),
    );
    const box = (dag().nodes.bevel.inputs.target as NodeRef).node;
    const lane = rows.filter((id) => ['mirror', 'array', 'bevel', box].includes(id));
    expect(lane).toEqual(['mirror', 'array', 'bevel', box]);
    // Mirror (last applied) sits at the top: it cannot move further up. Box (the base) at the
    // bottom: it cannot move further down.
    pick('mirror');
    expect((el('s-up-mirror') as HTMLButtonElement).disabled).toBe(true);
    pick(box);
    expect((el(`s-down-${box}`) as HTMLButtonElement).disabled).toBe(true);
  });

  it('▼ moves a row earlier in apply order, by one undo', () => {
    show(m.crate);
    // Mirror is on top (the output); ▼ moves it one place earlier in apply order.
    pick('mirror');
    click('s-down-mirror');
    expect((dag().nodes[m.crate.node].inputs.data as NodeRef).node).toBe('array');
    expect((dag().nodes.array.inputs.target as NodeRef).node).toBe('mirror');
    act(() => useDagStore.getState().undo());
    expect((dag().nodes[m.crate.node].inputs.data as NodeRef).node).toBe('mirror');
  });

  it('+ offers what fits on top of the row, and adds the one picked, leaving the selection', () => {
    show(m.crate);
    pick('remap');
    click('s-add-remap');
    expect(el('s-offer-Clamp')).not.toBeNull();
    expect(el('s-offer-BoxData')).toBeNull(); // no main input: it can't sit on a row
    click('s-offer-Clamp');
    const added = (dag().nodes[m.lag].inputs.in as NodeRef).node;
    expect(dag().nodes[added].type).toBe('Clamp');
    expect((dag().nodes[added].inputs.in as NodeRef).node).toBe('remap');
    expect(useSelectionStore.getState().selectedNodeId).toBe('remap');
  });

  it('deleting the selected row, however deep, leaves the selection on the stack, not on nothing', () => {
    show(m.crate);
    pick('array'); // in the Crate's data group, under the top row
    click('s-remove-array');
    expect(dag().nodes.array).toBeUndefined();
    expect(useSelectionStore.getState().selectedNodeId).toBe(m.crate.node);
  });

  it('duplicate puts a copy on top of the row and selects it, by one undo', () => {
    show(m.crate);
    pick('array');
    click('s-duplicate-array');
    const copy = (dag().nodes.mirror.inputs.target as NodeRef).node;
    expect(copy).not.toBe('array');
    expect(dag().nodes[copy].type).toBe('ArrayModifier');
    expect(dag().nodes[copy].params).toEqual(dag().nodes.array.params);
    expect((dag().nodes[copy].inputs.target as NodeRef).node).toBe('array');
    expect(useSelectionStore.getState().selectedNodeId).toBe(copy);
    expect(el(`s-toolbar-${copy}`)).not.toBeNull(); // the toolbar follows the selection
    act(() => useDagStore.getState().undo());
    expect((dag().nodes.mirror.inputs.target as NodeRef).node).toBe('array');
  });

  it('dragging a row onto another moves it there', () => {
    show(m.crate);
    const noise = el('s-row-noise')!;
    const remap = el('s-row-remap')!;
    act(() => {
      noise.dispatchEvent(new Event('dragstart', { bubbles: true }));
    });
    act(() => {
      remap.dispatchEvent(new Event('drop', { bubbles: true }));
    });
    expect((dag().nodes[m.lag].inputs.in as NodeRef).node).toBe('noise');
    expect((dag().nodes.noise.inputs.t as NodeRef | undefined)?.node).toBe('remap');
  });

  it('make unique gives the instance its own template', () => {
    show(m.crate);
    click(`s-unique-${m.lag}`);
    expect(dag().nodes[m.lag].type).toBe('template.Lag_2');
  });

  it('the routes of a list move up and down', () => {
    const scene = m.state.outputs.scene!;
    show(scene);
    const before = (dag().nodes[scene.node].inputs.children as NodeRef[]).map((r) => r.node);
    click(`s-route-down-${scene.node}:children[0]`);
    const after = (dag().nodes[scene.node].inputs.children as NodeRef[]).map((r) => r.node);
    expect(after).toEqual([before[1], before[0], ...before.slice(2)]);
  });
});

describe('quiet rows (#1894 S2)', () => {
  it('only the selected row has the toolbar; every row keeps its eye', () => {
    show(m.crate);
    expect(container.querySelectorAll('[data-testid^="s-toolbar-"]').length).toBe(0);
    expect(el('s-mute-mirror')).not.toBeNull();
    expect(el('s-mute-array')).not.toBeNull();
    pick('array');
    const bars = [...container.querySelectorAll('[data-testid^="s-toolbar-"]')];
    expect(bars.map((b) => b.getAttribute('data-testid'))).toEqual(['s-toolbar-array']);
    for (const edit of ['up', 'down', 'add', 'duplicate', 'remove']) {
      expect(el(`s-${edit}-array`), edit).not.toBeNull();
      expect(el(`s-${edit}-mirror`), edit).toBeNull();
    }
  });

  it('a row reads as its icon and name, with a badge only off the default', () => {
    show(m.crate);
    expect(el('s-row-mirror')?.textContent).toBe('◇Mirror Modifier●');
    expect(el('s-badge-mirror')).toBeNull();
    expect(el('s-icon-aimA')?.textContent).toBe('⌖');
  });

  it("the settings under the list are the selected row's, and absent with no row selected", () => {
    show(m.crate);
    expect(el('s-settings')).toBeNull();
    expect(el('s-overridden-blend-factor')).toBeNull();
    pick('blend');
    expect(el('s-settings')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="s-settings-type-"]').length).toBe(1);
    expect(el('s-settings-type-blend')).not.toBeNull();
  });
});

/** Types a value into an input or picks it in a select, as a person does (React reads the event). */
function type(id: string, value: string) {
  const target = el(id) as HTMLInputElement | HTMLSelectElement | null;
  if (!target) throw new Error(`no ${id} on the panel`);
  const proto = target instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!;
  act(() => {
    setter.call(target, value);
    target.dispatchEvent(
      new Event(target instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

describe('the mix bar (#1894 S3)', () => {
  const influence = (step: string) => influenceOf(dag(), m.barrel.node, step);

  it("is the selected row's, and absent with none selected", () => {
    show(m.barrel);
    expect(el('s-mix')).toBeNull();
    pick('barrelAim');
    expect(el('s-mix')?.getAttribute('data-mix')).toBe('wrap');
    expect((el('s-mix-amount') as HTMLInputElement).value).toBe('0.5');
  });

  it('a held influence is edited in place, by one undo', () => {
    show(m.barrel);
    pick('barrelAim');
    type('s-mix-amount', '0.2');
    const held = influence('barrelAim') as { nodeId: string };
    expect((dag().nodes[held.nodeId].params as { value: number }).value).toBe(0.2);
    act(() => useDagStore.getState().undo());
    expect((dag().nodes[held.nodeId].params as { value: number }).value).toBe(0.5);
  });

  it('a step with no influence yet gets one on the first change off 1, or keyable by ◇', () => {
    show(m.barrel);
    pick('barrelFollow');
    expect(influence('barrelFollow')).toEqual({ kind: 'none' });
    type('s-mix-amount', '0.3');
    expect(influence('barrelFollow')?.kind).toBe('value');
    act(() => useDagStore.getState().undo());
    expect(influence('barrelFollow')).toEqual({ kind: 'none' });
    click('s-mix-key');
    expect(influence('barrelFollow')?.kind).toBe('value');
    // From then on it is the shared animatable field, with its diamond.
    const held = influence('barrelFollow') as { nodeId: string };
    expect(
      container.querySelector(`[data-testid="inspector-diamond-${held.nodeId}-value"]`),
    ).not.toBeNull();
  });

  it('a modifier has nothing to mix: dimmed, saying why, no amount', () => {
    show(m.crate);
    pick('mirror');
    expect(el('s-mix')?.getAttribute('data-mix')).toBe('none');
    expect(el('s-mix')?.getAttribute('title')).toMatch(/Nothing to mix/);
    expect(el('s-mix-amount')).toBeNull();
  });

  it("an image layer's opacity and mode are its own params, set through the panel", () => {
    const s = applyOps(buildDefaultDagState(), [
      { type: 'addNode', nodeId: 'under', nodeType: 'Layer', params: {} },
      { type: 'addNode', nodeId: 'top', nodeType: 'Layer', params: {} },
      {
        type: 'connect',
        from: { node: 'under', socket: 'out' },
        to: { node: 'top', socket: 'below' },
      },
    ]).next;
    show({ node: 'top', socket: 'out' }, s);
    pick('top');
    expect(el('s-mix')?.getAttribute('data-mix')).toBe('own');
    type('s-mix-mode', 'screen');
    type('s-mix-amount', '0.4');
    expect(dag().nodes.top.params).toMatchObject({ blendMode: 'screen', opacity: 0.4 });
    expect((el('s-mix-mode') as HTMLSelectElement).value).toBe('screen');
  });
});
