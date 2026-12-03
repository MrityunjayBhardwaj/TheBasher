// #1818 — the Modifiers and Material cards share the Crate's data lane: each shows its own
// operators, the top one applied last, steps past the other's, and offers only its own.

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, applyOps } from '../core/dag';
import { useDagStore } from '../core/dag/store';
import type { NodeRef } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { buildCrateMockup, type CrateMockup } from '../test-utils/crateMockup';
import { MaterialCard, ModifiersCard } from './DataStackCards';
import { planStackEdit } from './stackEdit';
import { useSelectionStore } from './stores/selectionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

let container: HTMLDivElement;
let root: Root;
let m: CrateMockup;
let box: string;
const dag = () => useDagStore.getState().state;
const el = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = (id: string) => {
  const target = el(id);
  if (!target) throw new Error(`no ${id} on the card`);
  act(() => target.click());
};
/** The rows a card draws, top to bottom, by the node each one is. */
const rowsOf = (prefix: string) =>
  [...container.querySelectorAll(`[data-testid^="${prefix}-row-"]`)].map((e) =>
    e.getAttribute('data-testid')!.slice(`${prefix}-row-`.length),
  );
/** The data lane from the object down, by node id: index 0 is what the object reads. */
function lane(): string[] {
  const out: string[] = [];
  let at = dag().nodes[m.crate.node].inputs.data as NodeRef | undefined;
  while (at) {
    out.push(at.node);
    const node = dag().nodes[at.node];
    at = (node.inputs.target ?? node.inputs.in) as NodeRef | undefined;
  }
  return out;
}

beforeEach(() => {
  m = buildCrateMockup(buildDefaultDagState());
  box = (m.state.nodes.bevel.inputs.target as NodeRef).node;
  // A Set Material between Array and Mirror: the Crate's lane reads mirror ← mat ← array ← bevel ← box.
  const plan = planStackEdit(m.state, m.crate, {
    kind: 'add',
    nodeId: 'mat',
    nodeType: 'SetMaterialOp',
    place: { above: 'array' },
  });
  if (!plan.ok) throw new Error(plan.reason);
  const state = applyOps(m.state, plan.ops).next;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => useDagStore.getState().hydrate(state));
  act(() => useSelectionStore.getState().select(null));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the Modifiers card', () => {
  it("shows only the modifiers, the top one applied last, and the Set Material isn't one of them", () => {
    expect(lane()).toEqual(['mirror', 'mat', 'array', 'bevel', box]);
    act(() => root.render(<ModifiersCard nodeId={box} />));
    expect(rowsOf('modifier')).toEqual(['mirror', 'array', 'bevel']);
  });

  it('▼ steps past the Set Material it passes through, and the modifiers keep their order', () => {
    act(() => root.render(<ModifiersCard nodeId="mirror" />));
    act(() => useSelectionStore.getState().select('mirror')); // the toolbar is the selected row's (#1894 S2)
    click('modifier-down-mirror');
    expect(rowsOf('modifier')).toEqual(['array', 'mirror', 'bevel']);
    expect(lane().filter((id) => id !== 'mat')).toEqual(['array', 'mirror', 'bevel', box]);
    act(() => useSelectionStore.getState().select('array'));
    expect((el('modifier-up-array') as HTMLButtonElement).disabled).toBe(true);
    act(() => useSelectionStore.getState().select('bevel'));
    expect((el('modifier-down-bevel') as HTMLButtonElement).disabled).toBe(true);
  });

  it('"+ add" offers the modifiers only, in the menu\'s words', () => {
    act(() => root.render(<ModifiersCard nodeId={box} />));
    click('modifier-add-first');
    expect(el('modifier-offer-ArrayModifier')?.textContent).toBe('Array');
    expect(el('modifier-offer-SetMaterialOp')).toBeNull();
    expect(el('modifier-offer-Clamp')).toBeNull();
    click('modifier-offer-MirrorModifier');
    expect(dag().nodes[lane()[0]].type).toBe('MirrorModifier');
  });

  it('"+ add" opens one menu, not a second one under the row the object reads', () => {
    act(() => root.render(<ModifiersCard nodeId={box} />));
    click('modifier-add-first');
    expect(container.querySelectorAll('[data-testid="modifier-offer-ArrayModifier"]')).toHaveLength(
      1,
    );
  });

  it('on a camera it offers nothing and says why, where a mesh offers "+ add"', () => {
    const camera = (dag().nodes.n_camera?.inputs.data as NodeRef | undefined)?.node;
    expect(camera).toBeDefined();
    act(() => root.render(<ModifiersCard nodeId={camera!} />));
    expect(el('modifier-add-first')).toBeNull();
    expect(el('modifier-not-applicable')).not.toBeNull();
    act(() => root.render(<ModifiersCard nodeId={box} />));
    expect(el('modifier-add-first')).not.toBeNull();
  });
});

describe('the Material card', () => {
  it('shows only the Set Material, and it cannot move past itself', () => {
    act(() => root.render(<MaterialCard nodeId={box} />));
    expect(rowsOf('material-op')).toEqual(['mat']);
    act(() => useSelectionStore.getState().select('mat'));
    expect((el('material-op-up-mat') as HTMLButtonElement).disabled).toBe(true);
    expect((el('material-op-down-mat') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Set Material, then Override, and nothing else', () => {
    act(() => root.render(<MaterialCard nodeId={box} />));
    click('material-op-add-first');
    const offers = [...container.querySelectorAll('[data-testid^="material-op-offer-"]')].map(
      (e) => e.textContent,
    );
    expect(offers).toEqual(['Set Material', 'Override']);
  });

  it('says so when the lane holds none of its operators', () => {
    act(() => useDagStore.getState().hydrate(m.state));
    act(() => root.render(<MaterialCard nodeId={box} />));
    expect(rowsOf('material-op')).toEqual([]);
    expect(el('material-op-empty')?.textContent).toBe('No material operators.');
  });
});
