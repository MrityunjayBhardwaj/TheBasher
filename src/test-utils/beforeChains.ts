// #1811 — a state built today, put through a conversion written before constraint stacks were wired
// chains (v29), then through the v29 step that wired them, as a real old file goes.
//
// The camera-aim (v26) and light-aim (v27) steps say where the Track-To they add sits by its
// `order`: below what the object already carried. Only the v29 step reads that field now, so a test
// that runs one of those old steps over a fixture built today takes the chain wires off first, as
// they were before v29, and lets the v29 step wire every stack, the old step's addition included.
//
// REF: src/core/project/migrations.ts (`migrateConstraintsToChains`); issue #1811.

import type { DagState } from '../core/dag/state';
import type { NodeRef } from '../core/dag/types';
import { CONSTRAINT_CHAINS_FORMAT, migrateConstraintsToChains } from '../core/project/migrations';

const STEP_TYPES = new Set(['TrackTo', 'FollowPath']);

/**
 * `state` with every constraint chain unwired (its `OwnWorld` bottoms gone, each step's `in` and
 * each object's `constraints` cleared), then rewired by the v29 step. Throws on a chain holding
 * anything but steps on an `OwnWorld`, such as an influence blend: unwiring that would lose it.
 */
export function throughChainStep(state: DagState): DagState {
  const nodes = { ...state.nodes };
  for (const [id, node] of Object.entries(state.nodes)) {
    if (node.type === 'OwnWorld') {
      delete nodes[id];
      continue;
    }
    const below = node.inputs.in as NodeRef | undefined;
    if (STEP_TYPES.has(node.type) && below) {
      const from = state.nodes[below.node]?.type ?? '';
      if (from !== 'OwnWorld' && !STEP_TYPES.has(from))
        throw new Error(`throughChainStep: ${id} reads ${below.node} (${from}), not a plain chain`);
      const { in: _in, ...rest } = node.inputs;
      void _in;
      nodes[id] = { ...node, inputs: rest };
    } else if (node.inputs.constraints) {
      const { constraints: _c, ...rest } = node.inputs;
      void _c;
      nodes[id] = { ...node, inputs: rest };
    }
  }
  const out = migrateConstraintsToChains({
    formatVersion: CONSTRAINT_CHAINS_FORMAT - 1,
    state: { ...state, nodes },
  }) as { state: DagState };
  return out.state;
}
