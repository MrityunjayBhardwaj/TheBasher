// driverStack (#316) — the authoring half of the DRIVER stack: the per-param lanes the panel
// draws (since #1818 read by the translator, `driverLanesOf`), the source labels that make two
// rows on one param distinguishable, the mute/move/remove builders, and the panel's edits as
// those builders write them. The engine (order + mute + the shared enumeration) is #315; this is
// the surface over it.

import { beforeEach, describe, expect, it } from 'vitest';
import { applyOp, __resetRegistryForTests } from '../core/dag';
import { registerAllNodes } from '../nodes/registerAll';
import type { DagState } from '../core/dag/state';
import type { Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { resolveEvaluatedParam } from './resolveEvaluatedParam';
import {
  buildMoveDriverOps,
  buildRemoveDriverOps,
  buildToggleDriverMuteOp,
  driverSourceLabel,
  planDriverStackEdit,
} from './driverStack';
import { isDriverMuted } from './paramDrivers';
import { linkedDataNodeId } from './resolveDataParamOwner';
import { driverLanesOf, type DriverLane } from './stackTree';

const BOX_ID = 'n_box';
const METAL = 'material.metalness';
const ROUGH = 'material.roughness';
const ctxAt = (seconds: number) => ({ time: { frame: 0, seconds, normalized: 0 } });

const addClamp = (id: string, min: number): Op =>
  ({ type: 'addNode', nodeId: id, nodeType: 'Clamp', params: { min, max: 1 } }) as Op;
const addDriver = (id: string, paramPath: string, order: number): Op =>
  ({
    type: 'addNode',
    nodeId: id,
    nodeType: 'ParamDriver',
    params: { target: BOX_ID, paramPath, blendMode: 'replace', order },
  }) as Op;
const wire = (from: string, to: string): Op =>
  ({ type: 'connect', from: { node: from, socket: 'out' }, to: { node: to, socket: 'in' } }) as Op;

function withOps(...ops: Op[]): DagState {
  let state = buildDefaultDagState();
  for (const op of ops) state = applyOp(state, op).next;
  return state;
}

/** Two drivers on the metalness band (0.2 @ order 0, 0.8 @ order 1) + one on roughness. */
function buildBandedState(): DagState {
  return withOps(
    addClamp('c_a', 0.2),
    addClamp('c_b', 0.8),
    addClamp('c_r', 0.5),
    addDriver('d_a', METAL, 0),
    addDriver('d_b', METAL, 1),
    addDriver('d_r', ROUGH, 0),
    wire('c_a', 'd_a'),
    wire('c_b', 'd_b'),
    wire('c_r', 'd_r'),
  );
}

/** The fused-object lanes of the box (its own drivers only). */
const lanesOf = (state: DagState) => driverLanesOf(state, BOX_ID, null);
/** A lane's driver ids, top row first: the top one is applied last. */
const idsOf = (lane: DriverLane) => lane.rows.map((r) => r.nodeId);

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

describe('driverStack — the BAND is the unit (#316)', () => {
  it('groups drivers by param path — one stack per driven param, not one per object', () => {
    const lanes = lanesOf(buildBandedState());
    expect(lanes.map((b) => b.paramPath)).toEqual([METAL, ROUGH]); // sorted, stable
    expect(idsOf(lanes[0])).toEqual(['d_b', 'd_a']); // top (applied last) first
    expect(idsOf(lanes[1])).toEqual(['d_r']);
  });

  it('rows are labelled by their SOURCE — two ParamDrivers on a band must be tellable apart', () => {
    const state = buildBandedState();
    const labels = idsOf(lanesOf(state)[0]).map((id) => driverSourceLabel(state, state.nodes[id]));
    expect(labels).toEqual(['c_b', 'c_a']); // the wired compute nodes, not "ParamDriver" twice
    expect(new Set(labels).size).toBe(2);
  });

  it('labels the controller ROADS by what they read', () => {
    let state = withOps(
      { type: 'addNode', nodeId: 'ctl', nodeType: 'Null', params: {} } as Op,
      addDriver('d_x', METAL, 0),
    );
    state = applyOp(state, {
      type: 'setParam',
      nodeId: 'd_x',
      paramPath: 'sourceTransform',
      value: { node: 'ctl', channel: 'tx' },
    } as Op).next;
    expect(driverSourceLabel(state, state.nodes['d_x'])).toBe('ctl.tx');

    let vecState = withOps(
      { type: 'addNode', nodeId: 'ctl', nodeType: 'Null', params: {} } as Op,
      addDriver('d_v', 'position', 0),
    );
    vecState = applyOp(vecState, {
      type: 'setParam',
      nodeId: 'd_v',
      paramPath: 'sourceTransformVec',
      value: { node: 'ctl' },
    } as Op).next;
    expect(driverSourceLabel(vecState, vecState.nodes['d_v'])).toBe('ctl.position');
  });

  it('an unsourced driver says so rather than pretending to be bound', () => {
    const state = withOps(addDriver('d_0', METAL, 0));
    expect(driverSourceLabel(state, state.nodes['d_0'])).toBe('unbound');
  });

  it('a muted row still renders (so it can be re-enabled) and reads as muted', () => {
    let state = buildBandedState();
    state = applyOp(state, {
      type: 'setParam',
      nodeId: 'd_b',
      paramPath: 'mute',
      value: true,
    } as Op).next;
    const lane = lanesOf(state)[0];
    expect(idsOf(lane)).toEqual(['d_b', 'd_a']);
    expect(idsOf(lane).map((id) => isDriverMuted(state.nodes[id]))).toEqual([true, false]);
  });
});

describe('driverStack — the builders (#316)', () => {
  it('mute toggles, and the ROW the panel shows becomes the value the fold resolves', () => {
    let state = buildBandedState();
    // Top (0.8) wins.
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.8);
    const op = buildToggleDriverMuteOp(state, 'd_b')!;
    state = applyOp(state, op).next;
    // Bypassed → the one below it takes the band.
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.2);
    // …and toggling back restores it (not a one-way flag).
    state = applyOp(state, buildToggleDriverMuteOp(state, 'd_b')!).next;
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.8);
  });

  it('move reorders WITHIN the band — and the fold winner follows', () => {
    let state = buildBandedState();
    const ops = buildMoveDriverOps(state, 'd_a', 'up')!; // lift the bottom one above d_b
    for (const op of ops) state = applyOp(state, op).next;
    expect(idsOf(lanesOf(state)[0])).toEqual(['d_a', 'd_b']);
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.2); // d_a now on top
  });

  it('move is a NO-OP at the ends (the UI disables it; the builder refuses too)', () => {
    const state = buildBandedState();
    expect(buildMoveDriverOps(state, 'd_a', 'down')).toBeNull(); // already the bottom
    expect(buildMoveDriverOps(state, 'd_b', 'up')).toBeNull(); // already the top
    // A lone driver on its own band cannot move either way.
    expect(buildMoveDriverOps(state, 'd_r', 'up')).toBeNull();
    expect(buildMoveDriverOps(state, 'd_r', 'down')).toBeNull();
  });

  it('move does NOT reach across bands — a driver on another param is not a neighbour', () => {
    let state = buildBandedState();
    const ops = buildMoveDriverOps(state, 'd_a', 'up')!;
    for (const op of ops) state = applyOp(state, op).next;
    // The roughness band is untouched by a metalness reorder.
    expect(resolveEvaluatedParam(state, BOX_ID, ROUGH, ctxAt(0))?.value).toBeCloseTo(0.5);
    expect(idsOf(lanesOf(state)[1])).toEqual(['d_r']);
  });

  it('remove drops the driver and hands the band back to the one below', () => {
    let state = buildBandedState();
    for (const op of buildRemoveDriverOps(state, 'd_b')!) state = applyOp(state, op).next;
    expect(idsOf(lanesOf(state)[0])).toEqual(['d_a']);
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.2);
  });

  it('removing the LAST driver on a band drops the band and frees the param to its base', () => {
    let state = buildBandedState();
    for (const id of ['d_a', 'd_b']) {
      for (const op of buildRemoveDriverOps(state, id)!) state = applyOp(state, op).next;
    }
    expect(lanesOf(state).map((b) => b.paramPath)).toEqual([ROUGH]);
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))).toBeNull(); // base fallback
  });

  it('the builders refuse a non-driver node (the panel can only be pointed at drivers)', () => {
    const state = buildBandedState();
    expect(buildToggleDriverMuteOp(state, BOX_ID)).toBeNull();
    expect(buildMoveDriverOps(state, BOX_ID, 'up')).toBeNull();
    expect(buildRemoveDriverOps(state, BOX_ID)).toBeNull();
  });
});

describe('driverLanesOf — both halves of a split object (#425)', () => {
  // The default box is split-native: `n_box` (Object) poses `n_box_data` (BoxData) via `data`.
  const DATA_ID = 'n_box_data';

  it('merges the object and data halves by param path — the exact-id form misses the data half', () => {
    const state = withOps(
      addClamp('c_o', 0.2),
      addClamp('c_d', 0.8),
      // an object-half driver (transform lives on the Object) and a data-half driver (material).
      {
        type: 'addNode',
        nodeId: 'd_o',
        nodeType: 'ParamDriver',
        params: { target: BOX_ID, paramPath: 'position', blendMode: 'replace', order: 0 },
      } as Op,
      {
        type: 'addNode',
        nodeId: 'd_d',
        nodeType: 'ParamDriver',
        params: { target: DATA_ID, paramPath: METAL, blendMode: 'replace', order: 0 },
      } as Op,
      wire('c_o', 'd_o'),
      wire('c_d', 'd_d'),
    );
    // Exact-id on the Object sees only its own driver.
    expect(lanesOf(state).map((b) => b.paramPath)).toEqual(['position']);
    // Both-halves reaches the data node and merges, sorted by param path.
    const lanes = driverLanesOf(state, BOX_ID, linkedDataNodeId(state, BOX_ID));
    expect(lanes.map((b) => b.paramPath)).toEqual([METAL, 'position']);
    expect(idsOf(lanes.find((b) => b.paramPath === METAL)!)).toEqual(['d_d']);
  });

  it('a fused object (no data half) reads its own drivers only', () => {
    const state = buildBandedState();
    expect(driverLanesOf(state, BOX_ID, BOX_ID)).toEqual(lanesOf(state));
  });
});

describe('planDriverStackEdit — the panel edits a driver lane with field writes (#1818)', () => {
  const run = (state: DagState, edit: Parameters<typeof planDriverStackEdit>[2]) => {
    const plan = planDriverStackEdit(state, lanesOf(state)[0].rows, edit);
    if (!plan.ok) throw new Error(plan.reason);
    return plan.ops.reduce((s, op) => applyOp(s, op).next, state);
  };

  it('▲ on the lower row applies it later: an `order` swap, and the fold winner follows', () => {
    let state = buildBandedState();
    const wiresBefore = JSON.stringify(Object.values(state.nodes).map((n) => n.inputs));
    state = run(state, { kind: 'move', row: 'd_a', to: 0 });
    expect(idsOf(lanesOf(state)[0])).toEqual(['d_a', 'd_b']);
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.2);
    // Drawn, not rewired: no wire changed.
    expect(JSON.stringify(Object.values(state.nodes).map((n) => n.inputs))).toBe(wiresBefore);
    // ▼ puts it back.
    state = run(state, { kind: 'move', row: 'd_a', to: 1 });
    expect(idsOf(lanesOf(state)[0])).toEqual(['d_b', 'd_a']);
  });

  it('mute and delete are the driver builders', () => {
    let state = run(buildBandedState(), { kind: 'mute', row: 'd_b' });
    expect(state.nodes.d_b.params.mute).toBe(true);
    expect(resolveEvaluatedParam(state, BOX_ID, METAL, ctxAt(0))?.value).toBeCloseTo(0.2);
    state = run(state, { kind: 'delete', row: 'd_b' });
    expect(state.nodes.d_b).toBeUndefined();
    expect(idsOf(lanesOf(state)[0])).toEqual(['d_a']);
  });

  it('refuses what a driver lane has no meaning for, and says why', () => {
    const state = buildBandedState();
    const rows = lanesOf(state)[0].rows;
    const reason = (edit: Parameters<typeof planDriverStackEdit>[2]) => {
      const plan = planDriverStackEdit(state, rows, edit);
      return plan.ok ? null : plan.reason;
    };
    expect(
      reason({ kind: 'add', nodeId: 'x', nodeType: 'ParamDriver', place: { above: 'd_b' } }),
    ).toMatch(/parameter row/);
    expect(reason({ kind: 'regroup', row: 'd_a', place: { above: 'd_b' } })).toMatch(/no wires/);
    expect(reason({ kind: 'move', row: 'd_r', to: 0 })).toMatch(/not a driver in this list/);
    expect(reason({ kind: 'move', row: 'd_b', to: 0 })).not.toBeNull(); // already on top
  });
});
