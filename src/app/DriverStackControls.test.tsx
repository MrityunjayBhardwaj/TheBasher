// DriverStackControls (#425) — the driver MANAGING panel reaches through the object↔data split,
// rendered to the DOM (OBSERVATION). The default box is split-native (`n_box` Object → `n_box_data`
// data). A driver on a data-half param (material) targets the DATA node, while the director selects
// the Object. V112: a managing surface aggregates the halves under the object — so the Object's
// driver panel must draw that driver with a removable row. Before the reach it drew the empty state,
// which is the bug this ticket's worst symptom names: "the driver exists, drives, and has no row
// anywhere to bypass, reorder or delete it."

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, applyOps } from '../core/dag';
import type { DagState } from '../core/dag/state';
import { useDagStore } from '../core/dag/store';
import type { Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { DriverStackControls } from './DriverStackControls';
import { useSelectionStore } from './stores/selectionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOX_ID = 'n_box';
const BOX_DATA_ID = 'n_box_data';

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

let container: HTMLDivElement;
let root: Root;
const el = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

function show(state: DagState, nodeId: string) {
  act(() => useDagStore.getState().hydrate(state));
  act(() => root.render(<DriverStackControls nodeId={nodeId} />));
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** A driver on the DATA half: a Clamp source wired into a ParamDriver whose target is `n_box_data`
 *  (material lives on the data node), order 0. This is what the inspector mints when you bind a
 *  driver to a cube's colour. */
function boxWithDataHalfDriver(): DagState {
  return applyOps(buildDefaultDagState(), [
    { type: 'addNode', nodeId: 'c_data', nodeType: 'Clamp', params: { min: 0.3, max: 1 } },
    {
      type: 'addNode',
      nodeId: 'd_data',
      nodeType: 'ParamDriver',
      params: {
        target: BOX_DATA_ID,
        paramPath: 'material.metalness',
        blendMode: 'replace',
        order: 0,
      },
    },
    {
      type: 'connect',
      from: { node: 'c_data', socket: 'out' },
      to: { node: 'd_data', socket: 'in' },
    },
  ] as Op[]).next;
}

describe('DriverStackControls — a managing surface reaches the data half (#425, V112)', () => {
  it('a data-half driver draws a removable row when the OBJECT is selected', () => {
    show(boxWithDataHalfDriver(), BOX_ID); // selected = the Object; driver is on n_box_data
    // The band for the data-half param renders under the Object, not the empty state.
    expect(el('driver-bands')).not.toBeNull();
    expect(el('driver-band-material.metalness')).not.toBeNull();
    // The driver has a row AND a remove control — the exact affordance the bug said was missing.
    expect(el('driver-row-d_data')).not.toBeNull();
    expect(el('driver-mute-d_data')).not.toBeNull(); // the eye is on every row
    act(() => useSelectionStore.getState().select('d_data')); // the toolbar is the selected row's (#1894 S2)
    expect(el('driver-remove-d_data')).not.toBeNull();
    expect(el('driver-mute-d_data')).not.toBeNull();
  });

  it('a fused object with no driver still shows the empty state (unchanged)', () => {
    show(buildDefaultDagState(), BOX_ID);
    expect(el('driver-bands')).toBeNull();
    expect(el('driver-empty')).not.toBeNull(); // the card says how a driver is made
  });
});

/** Two drivers on the box's own metalness: `d_lo` applied first (order 0), `d_hi` last (order 1). */
function boxWithTwoDrivers(): DagState {
  const driver = (id: string, order: number): Op =>
    ({
      type: 'addNode',
      nodeId: id,
      nodeType: 'ParamDriver',
      params: { target: BOX_DATA_ID, paramPath: 'material.metalness', blendMode: 'replace', order },
    }) as Op;
  return applyOps(buildDefaultDagState(), [
    { type: 'addNode', nodeId: 'c_lo', nodeType: 'Clamp', params: { min: 0.2, max: 1 } },
    { type: 'addNode', nodeId: 'c_hi', nodeType: 'Clamp', params: { min: 0.8, max: 1 } },
    driver('d_lo', 0),
    driver('d_hi', 1),
    { type: 'connect', from: { node: 'c_lo', socket: 'out' }, to: { node: 'd_lo', socket: 'in' } },
    { type: 'connect', from: { node: 'c_hi', socket: 'out' }, to: { node: 'd_hi', socket: 'in' } },
  ] as Op[]).next;
}

describe('the Drivers card is the one stack panel (#1818)', () => {
  const rowIds = () =>
    [...container.querySelectorAll('[data-testid^="driver-row-"]')].map((e) =>
      e.getAttribute('data-testid')!.replace('driver-row-', ''),
    );

  it('draws each param as a stack panel, last applied on top, rows named by their source', () => {
    show(boxWithTwoDrivers(), BOX_ID);
    expect(el('driver-panel')).not.toBeNull();
    expect(rowIds()).toEqual(['d_hi', 'd_lo']);
    expect(el('driver-row-d_hi')!.textContent).toContain('c_hi');
    // The top row can't go later, the bottom one can't go earlier.
    act(() => useSelectionStore.getState().select('d_hi'));
    expect((el('driver-up-d_hi') as HTMLButtonElement).disabled).toBe(true);
    // A driver is bound on its param row: the card offers no add, and no copy, anywhere.
    expect(container.querySelector('[data-testid^="driver-add-"]')).toBeNull();
    expect(container.querySelector('[data-testid^="driver-duplicate-"]')).toBeNull();
    act(() => useSelectionStore.getState().select('d_lo'));
    expect((el('driver-down-d_lo') as HTMLButtonElement).disabled).toBe(true);
  });

  it('▲ on the bottom row writes `order`, not a wire, and the row goes on top', () => {
    show(boxWithTwoDrivers(), BOX_ID);
    act(() => useSelectionStore.getState().select('d_lo'));
    act(() => (el('driver-up-d_lo') as HTMLButtonElement).click());
    expect(rowIds()).toEqual(['d_lo', 'd_hi']);
    const nodes = useDagStore.getState().state.nodes;
    expect((nodes.d_lo.params as { order: number }).order).toBe(1);
    expect((nodes.d_hi.params as { order: number }).order).toBe(0);
    expect(nodes.d_lo.inputs.in).toEqual({ node: 'c_lo', socket: 'out' });
  });
});
