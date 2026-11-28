// DriverStackControls — the Drivers card: the driver stacks of an object, drawn by the one stack
// panel (#1818), as every other stack is.
//
// Drivers are DRAWN, not rewired (decided 2026-11-05). A driver has no wire to its param: it names
// its `target` and `paramPath` and takes its place by `order`. The translator reads that order as
// a chain (`driverLanesOf`, stackTree.ts) and the panel draws it, the top row applied last; its
// edits stay `mute`, `order` and delete writes (`planDriverStackEdit`, driverStack.ts).
//
// ONE STACK PER PARAM, not one per object. An object has a single constraint stack but as many
// driver stacks as it has driven params, because the fold groups by paramPath: two drivers
// contend only when they write the SAME param. Rendering them as one flat list would imply an
// ordering between a driver on `intensity` and one on `position` that the engine does not have.
// So each param gets its own panel, under its param path.
//
// No "+ add" here: a driver needs a SOURCE to mean anything, and the source picker lives on the
// param row (ParamDriverBind), where the param is already known. This card is where you SEE the
// stack you built: order it, bypass it, remove it.
//
// A row reads as its SOURCE (`driverSourceLabel`): every driver is a ParamDriver, so its own name
// would make two rows on one param look the same.
//
// REF: src/app/StackPanel.tsx (the panel); src/app/stackTree.ts (`driverLanesOf`);
//      src/app/driverStack.ts (the edits); src/app/paramDrivers.ts (the fold these rows describe).

import { useMemo } from 'react';
import { useDagStore } from '../core/dag/store';
import type { DagState } from '../core/dag/state';
import { driverSourceLabel, planDriverStackEdit } from './driverStack';
import { linkedDataNodeId } from './resolveDataParamOwner';
import { StackPanel } from './StackPanel';
import type { StackEdit } from './stackEdit';
import { driverLanesOf, type DriverLane } from './stackTree';

/** The object a driver row belongs to. Select the driven OBJECT and you see its stacks; select a
 *  DRIVER in one of them and you still see the same stacks (its own `target`), so a selected
 *  driver shows the stack it belongs to AND its own params below. */
function resolveDriverTarget(state: DagState, nodeId: string): string {
  const node = state.nodes[nodeId];
  if (node?.type === 'ParamDriver') {
    const t = (node.params as { target?: unknown }).target;
    if (typeof t === 'string' && t && state.nodes[t]) return t;
  }
  return nodeId;
}

const sourceOf = (state: DagState, nodeId: string) => {
  const node = state.nodes[nodeId];
  return node ? driverSourceLabel(state, node) : nodeId;
};

function DriverLanePanel({ target, lane }: { target: string; lane: DriverLane }) {
  const output = useMemo(() => ({ node: target, socket: 'out' }), [target]);
  const chain = useMemo(
    () => ({
      rows: lane.rows,
      plan: (state: DagState, edit: StackEdit) => planDriverStackEdit(state, lane.rows, edit),
    }),
    [lane.rows],
  );
  return (
    <StackPanel
      output={output}
      chain={chain}
      nameOf={sourceOf}
      canAdd={false}
      emptyLabel="No drivers."
      testIdPrefix="driver"
    />
  );
}

export function DriverStackControls({ nodeId }: { nodeId: string }) {
  const state = useDagStore((s) => s.state);
  const target = resolveDriverTarget(state, nodeId);
  // #425 — reach through the object↔data split (a managing surface aggregates the halves under the
  // object). A driver on a data-half param (material/size) targets the DATA node, so selecting the
  // Object must still show — and let you bypass / reorder / remove — that driver.
  const lanes = useMemo(
    () => driverLanesOf(state, target, linkedDataNodeId(state, target)),
    [state, target],
  );

  if (lanes.length === 0) {
    return (
      <p data-testid="driver-empty" className="px-1 py-0.5 text-xs text-fg/60">
        No drivers. Bind one from a parameter row.
      </p>
    );
  }

  return (
    <div data-testid="driver-bands" className="flex flex-col gap-2">
      {lanes.map((lane) => (
        <div key={lane.paramPath} className="flex flex-col gap-1">
          <p
            data-testid={`driver-band-${lane.paramPath}`}
            className="px-1 font-mono text-[10px] text-fg/60"
            title={lane.paramPath}
          >
            → {lane.paramPath}
          </p>
          <DriverLanePanel target={target} lane={lane} />
        </div>
      ))}
    </div>
  );
}
