// constraintStack — the authoring half of the constraint stack (#312): add writes `target` + an
// `order` above the stack, and remove drops the node. Mute and move are the stack panel's edits
// now (`stackEdit.ts`, tested there), and the Constraints card's rows come from the wires
// (`stackTree.ts`), so their old builders and row list went with the old panel (#1818).

import { beforeEach, describe, expect, it } from 'vitest';
import { applyOp, __resetRegistryForTests } from '../core/dag';
import type { DagState } from '../core/dag/state';
import type { Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { buildAddConstraintOps, buildRemoveConstraintOps } from './constraintStack';
import { constraintStackForTarget } from './nodeConstraints';

const BOX_ID = 'n_box';

function apply(state: DagState, ops: Op[]): DagState {
  return ops.reduce((s, op) => applyOp(s, op).next, state);
}

/** Add `n` constraints to the box through the real op-builder. */
function withConstraints(n: number): { state: DagState; ids: string[] } {
  let state = buildDefaultDagState();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const res = buildAddConstraintOps(state, BOX_ID, 'TrackTo', `n_c${i}`)!;
    state = apply(state, res.ops);
    ids.push(res.constraintId);
  }
  return { state, ids };
}

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

describe('constraintStack — add (edge-less)', () => {
  it('adds a constraint carrying the target, with NO wiring', () => {
    const { state, ids } = withConstraints(1);
    const node = state.nodes[ids[0]];
    expect(node.type).toBe('TrackTo');
    expect((node.params as { target: string }).target).toBe(BOX_ID);
    // The species is edge-less: adding a constraint dispatches exactly one op.
    const res = buildAddConstraintOps(state, BOX_ID, 'TrackTo');
    expect(res!.ops).toHaveLength(1);
    expect(res!.ops[0].type).toBe('addNode');
  });

  it('each new constraint lands on TOP of the stack', () => {
    const { state, ids } = withConstraints(3);
    const stack = constraintStackForTarget(state.nodes, BOX_ID);
    expect(stack.map((m) => m.nodeId)).toEqual(ids);
    // #1811 — by the wires alone: the new node carries no `order` to say otherwise.
    for (const id of ids) expect('order' in (state.nodes[id].params as object)).toBe(false);
  });

  it('returns null for an unknown target', () => {
    expect(buildAddConstraintOps(buildDefaultDagState(), 'n_nope', 'TrackTo')).toBeNull();
  });
});

describe('constraintStack — remove', () => {
  it('drops the node (nothing to unwire)', () => {
    const { state, ids } = withConstraints(2);
    const ops = buildRemoveConstraintOps(state, ids[0])!;
    expect(ops).toEqual([{ type: 'removeNode', nodeId: ids[0] }]);
    const next = apply(state, ops);
    expect(constraintStackForTarget(next.nodes, BOX_ID).map((m) => m.nodeId)).toEqual([ids[1]]);
  });
});
