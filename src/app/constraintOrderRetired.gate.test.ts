// #1811 — nothing reads a constraint's `order`. The wires order an object's chain: a new step joins
// on top unless whoever adds it wires it lower, and a move only rewires.
//
// Each check reddens on one way the field could come back:
//   1. the schema takes it again                  → an add carrying `order` stops being refused;
//   2. a commit places a new step by it           → a step minted with a low `order` lands below;
//   3. the stack sorts by it before the wires     → two off-chain steps come back by `order`;
//   4. the helper that computed it returns        → its name appears in source again.
// Checks 2 and 3 mint the field by hand, as no op can write it any more: what they pin is that a
// reader ignores it, so a reader that starts honouring it reddens.
//
// REF: src/core/dag/chainEdit.ts (`chainFollowUpOps`); src/app/nodeConstraints.ts
//      (`relationalPoseStackForTarget`); src/core/project/migrations.ts
//      (`migrateRetireConstraintOrder`); issue #1811.

import { beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, getNodeType } from '../core/dag/registry';
import { applyOp, applyOps } from '../core/dag/ops';
import type { DagState } from '../core/dag/state';
import type { Op } from '../core/dag/types';
import { addStepOps, chainFollowUpOps, readChain } from '../core/dag/chainEdit';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { makeSplitCube } from '../test-utils/splitCube';
import { mentionsInCode } from '../test-utils/sourceScan';
import { sourceFiles } from '../../tools/gates/sourceFiles';
import { relationalPoseStackForTarget } from './nodeConstraints';

const STEP_TYPES = ['TrackTo', 'FollowPath'] as const;

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

const cube = (s: DagState, id: string) =>
  makeSplitCube(s, {
    objectId: id,
    position: [1, 0, 0],
    connectTo: { node: 'n_scene', socket: 'children' },
  }).state;
/** `id`'s params with an `order` written straight onto the node, as no op can write it now. */
const withOrder = (s: DagState, id: string, order: number): DagState => ({
  ...s,
  nodes: {
    ...s.nodes,
    [id]: { ...s.nodes[id], params: { ...(s.nodes[id].params as object), order } },
  },
});
const ids = (s: DagState, object: string) =>
  relationalPoseStackForTarget(s.nodes, object, true).map((m) => m.nodeId);

describe('#1811 — a constraint has no order', () => {
  it.each(STEP_TYPES)('%s has no `order` param, and an add carrying one is refused', (type) => {
    const shape = (getNodeType(type)!.paramSchema as unknown as { shape: object }).shape;
    expect(Object.keys(shape)).not.toContain('order');
    const s = cube(buildDefaultDagState(), 'a');
    expect(() =>
      applyOp(s, {
        type: 'addNode',
        nodeId: 'step',
        nodeType: type,
        params: { target: 'a', order: 0 },
      } as Op),
    ).toThrow(/has no field at order/);
  });

  it('a commit puts a new step on top, whatever order is minted on it', () => {
    let s = cube(buildDefaultDagState(), 'a');
    s = applyOps(s, addStepOps(s, 'a', 'first', 'TrackTo', { aimPoint: [5, 0, 0] })!).next;
    const prev = s;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'late',
      nodeType: 'TrackTo',
      params: { target: 'a', aimPoint: [0, 5, 0] },
    } as Op).next;
    // An `order` far below the step already there: placing by it would wire this one under it.
    s = withOrder(withOrder(s, 'first', 0), 'late', -100);
    s = applyOps(s, chainFollowUpOps(prev, s)).next;
    expect(readChain(s, 'a')!.steps.map((step) => step.id)).toEqual(['first', 'late']);
  });

  it('the stack reads in wire order, and off the chain in node-table order, whatever order says', () => {
    let s = cube(buildDefaultDagState(), 'a');
    s = applyOps(s, addStepOps(s, 'a', 'low', 'TrackTo', { aimPoint: [5, 0, 0] })!).next;
    s = applyOps(s, addStepOps(s, 'a', 'high', 'TrackTo', { aimPoint: [0, 5, 0] })!).next;
    s = withOrder(withOrder(s, 'low', 9), 'high', -9);
    expect(ids(s, 'a')).toEqual(['low', 'high']);

    // Two steps on an object that ends no chain (its data half): nothing wires them, so the only
    // thing that could order them is the field. The table says first, then second.
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'first_off',
      nodeType: 'TrackTo',
      params: { target: 'a_data' },
    } as Op).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'second_off',
      nodeType: 'FollowPath',
      params: { target: 'a_data' },
    } as Op).next;
    s = withOrder(withOrder(s, 'first_off', 5), 'second_off', -5);
    expect(ids(s, 'a_data')).toEqual(['first_off', 'second_off']);
  });

  it('no source names the helper that gave a new step its order', () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.filter(([, src]) => mentionsInCode(src, 'nextConstraintOrder')).map(([p]) => p),
    ).toEqual([]);
  });
});
