// driverStack — the AUTHORING half of the DRIVER (relational-CHOP → param) stack
// (#316). The third member of the family, and the contrast across the three files is
// the whole taxonomy:
//
//   operatorStack  (SOP)        : a wired sub-chain. add/move/remove = RE-WIRING.
//   constraintStack(CHOP → pose): an edge-LESS set on one `target`, ordered by an
//                                 `order` field. add/move/remove = FIELD WRITES.
//   driverStack    (CHOP → param): the same edge-less set, but keyed one level finer —
//                                 by (`target`, `paramPath`). An object has ONE constraint
//                                 stack and MANY driver stacks: one per driven param BAND.
//
// THE BAND is the unit. Two drivers only contend when they write the SAME param, because
// the fold groups by paramPath (overlayChannels). So ordering, muting and reordering are
// all per-band — a driver on `intensity` and one on `position` never compete, and the
// panel renders them as separate stacks rather than one misleading list.
//
// No rows are listed here (#1818). The stack panel draws drivers like every other lane, from the
// translator's `driverLanesOf` (stackTree.ts), which reads `driverStackForTarget`
// (paramDrivers.ts), the SAME scan + sort the fold consumes, muted members included, so the rows
// can't drift from what renders. What stays here is how the panel's edits are written:
// `planDriverStackEdit` turns them into these `mute` / `order` / delete writes.
//
// There is deliberately NO "+ Add" builder here. A driver is only meaningful once it has a
// SOURCE (an unbound one would fold a constant 0 straight onto the param and visibly break
// it), and choosing a source is what `ParamDriverBind` does on the param row — where the
// param, and therefore the band, is already known. The panel MANAGES the stack; the param
// row CREATES it. That is not a gap: it is where the affordance belongs.
//
// Every mutation is a pure Op[] (dispatchAtomic at the call site → save/undo/animate for
// free, V1), mirroring operatorStack/constraintStack.
//
// REF: src/app/paramDrivers.ts (the shared enumeration + the fold it feeds);
//      src/app/DriverStackControls.tsx (the panel); src/app/stackTree.ts (`driverLanesOf`);
//      src/app/constraintStack.ts (the pose twin); src/app/ParamDriverBind.tsx (the source
//      picker = the create road).

import type { DagState } from '../core/dag/state';
import type { Node, Op } from '../core/dag/types';
import { driverStackForTarget, isDriverMuted } from './paramDrivers';
import type { StackEdit, StackEditPlan } from './stackEdit';
import { buildDeleteNodesOps } from './sceneNodeActions';
import { nodeDisplayName } from './sceneTreeWalk';
import { transformSourceOf, transformVecSourceOf } from './transformChannelSource';

function nameOf(state: DagState, nodeId: string | undefined): string {
  return nodeId && state.nodes[nodeId] ? nodeDisplayName(state.nodes, nodeId) : '?';
}

/**
 * What a driver row SAYS. Not the driver's own node name — every ParamDriver is called
 * "ParamDriver", so a band with two of them would render two identical rows and the panel
 * would be useless. A driver is identified by its SOURCE, so name that: the controller
 * channel it reads, the spare it pulls, or the compute node wired into it.
 */
export function driverSourceLabel(state: DagState, driver: Node): string {
  const p = (driver.params ?? {}) as {
    sourceSpare?: { node?: string; key?: string };
  };

  // The vec controller road (#300 F2b) — the whole position of a Point controller.
  const vec = transformVecSourceOf(driver);
  if (vec) return `${nameOf(state, vec.node)}.position`;

  // The scalar Transform-Channel road (#296) — one channel of a controller (Null).
  const xf = transformSourceOf(driver);
  if (xf) return `${nameOf(state, xf.node)}.${xf.channel}`;

  // The spare road (#294) — a promoted knob on another node (the Houdini `ch()` pull).
  const spare = p.sourceSpare;
  if (spare?.node && spare.key) return `${nameOf(state, spare.node)}.${spare.key}`;

  // The wired road (#293) — the compute node feeding `in` (a Lag, a Solver, a
  // SampleGeometry, a Math chain…). Its own name is the most useful thing to show.
  // ONE socket since #609: `in` accepts Number or Vector3, so there is no second name
  // to check and no precedence between them to get backwards.
  const binding = driver.inputs?.in;
  const ref = (Array.isArray(binding) ? binding[0] : binding) as { node?: string } | undefined;
  if (ref?.node) return nameOf(state, ref.node);

  return 'unbound';
}

/** Bypass / un-bypass a driver. (`mute` — same param name the constraint twin uses; the
 *  geometry modifier spells the same idea `muted`. The shared row component takes a
 *  normalized boolean, and each builder writes its own field.) */
export function buildToggleDriverMuteOp(state: DagState, driverId: string): Op | null {
  const node = state.nodes[driverId];
  if (!node || node.type !== 'ParamDriver') return null;
  return { type: 'setParam', nodeId: driverId, paramPath: 'mute', value: !isDriverMuted(node) };
}

/**
 * Move a driver one slot up (later) or down (earlier) WITHIN ITS BAND — a swap of the two
 * members' `order` values, the edge-less analogue of the geometry stack's re-wire. Written
 * as two setParams so it is one undo entry and the orders stay a clean permutation.
 *
 * Scoped to the band (target + paramPath) because that is the only place drivers contend:
 * swapping against a driver on a DIFFERENT param would reorder nothing the fold can see.
 */
export function buildMoveDriverOps(
  state: DagState,
  driverId: string,
  dir: 'up' | 'down',
): Op[] | null {
  const node = state.nodes[driverId];
  if (!node || node.type !== 'ParamDriver') return null;
  const p = (node.params ?? {}) as { target?: unknown; paramPath?: unknown };
  if (typeof p.target !== 'string' || !p.target) return null;
  if (typeof p.paramPath !== 'string' || !p.paramPath) return null;

  const band = driverStackForTarget(state.nodes, p.target, p.paramPath, true);
  const i = band.findIndex((d) => d.id === driverId);
  if (i < 0) return null;
  const j = dir === 'up' ? i + 1 : i - 1;
  if (j < 0 || j >= band.length) return null; // already at the end — the UI disables this

  const orderOf = (n: Node): number => {
    const o = ((n.params ?? {}) as { order?: unknown }).order;
    return typeof o === 'number' ? o : 0;
  };
  const a = band[i];
  const b = band[j];
  // Equal orders (any project authored before the bind sites assigned them) would make a
  // swap a no-op — assign the NEIGHBOUR'S INDEX-derived slot instead so the move is always
  // observable. Same guard the constraint twin uses.
  const aOrder = orderOf(a) === orderOf(b) ? j : orderOf(b);
  const bOrder = orderOf(a) === orderOf(b) ? i : orderOf(a);
  return [
    { type: 'setParam', nodeId: a.id, paramPath: 'order', value: aOrder },
    { type: 'setParam', nodeId: b.id, paramPath: 'order', value: bOrder },
  ];
}

/** Remove a driver, through the shared delete (#1560). Its SOURCE (the compute node feeding
 *  `in`) used to be left alone on purpose, as "an ordinary graph node the user can delete
 *  themselves" — but no gesture deletes one, so removing a spring left its Solver and the nine
 *  nodes inside it in the file for good. The driver owns that wire now: the source goes when
 *  this was its last reader, and a source another driver still reads stays. */
export function buildRemoveDriverOps(state: DagState, driverId: string): Op[] | null {
  const node = state.nodes[driverId];
  if (!node || node.type !== 'ParamDriver') return null;
  return buildDeleteNodesOps(state, [driverId]);
}

/**
 * A stack panel edit on a driver lane (`driverLanesOf`, #1818), as the driver edits above write it:
 * drivers are drawn, not rewired (decided 2026-11-05), so mute, move and delete stay `mute`,
 * `order` and delete writes, and nothing becomes a wire. A move is one step, as ▲ and ▼ make it:
 * the lane's top row is applied last, so a lower index is later. Adding is refused: a driver is
 * made on its param row, where its source is picked (`ParamDriverBind`).
 */
export function planDriverStackEdit(
  state: DagState,
  rows: readonly { readonly key: string; readonly nodeId: string }[],
  edit: StackEdit,
): StackEditPlan {
  const refuse = (reason: string): StackEditPlan => ({ ok: false, reason });
  if (edit.kind === 'add') return refuse('A driver is bound from its parameter row.');
  if (edit.kind !== 'mute' && edit.kind !== 'move' && edit.kind !== 'delete') {
    return refuse('Drivers are ordered in their list; they have no wires to change.');
  }
  const from = rows.findIndex((r) => r.key === edit.row);
  if (from < 0) return refuse(`"${edit.row}" is not a driver in this list.`);
  const id = rows[from].nodeId;
  let ops: Op[] | null;
  if (edit.kind === 'mute') {
    const op = buildToggleDriverMuteOp(state, id);
    ops = op ? [op] : null;
  } else if (edit.kind === 'delete') {
    ops = buildRemoveDriverOps(state, id);
  } else {
    if (Math.abs(edit.to - from) !== 1) return refuse('A driver moves one place at a time.');
    ops = buildMoveDriverOps(state, id, edit.to < from ? 'up' : 'down');
  }
  return ops ? { ok: true, ops } : refuse(`"${id}" can't be changed that way.`);
}
