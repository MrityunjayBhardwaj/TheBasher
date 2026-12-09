// AnimLayersStack — the inspector's Anim Layers tab (#1988): a character's pose layers as a stack,
// drawn by the SAME StackPanel as Modifiers / Constraints / Materials, with the pose-only extras
// around it.
//
// CONSOLIDATION (#1988). A pose layer is a declared chain in a lane, so its rows, reorder, add,
// delete, mute and the keyable weight+mode mix bar are the shared stack panel's — byte for byte the
// other tabs, and the pose lane's one owner of order is that panel, as for every lane. Only what the
// shared panel has no concept of lives here, around it:
//   - the locked base at the bottom (the character's own motion, read off the rest pose), kept out
//     of the panel so the generic toolbar never offers to move or delete it;
//   - solo (a pose-layer state the shared row does not carry — mute is the row's eye);
//   - Bake down (the agent's bake verb at the selected layer);
//   - the selected layer's bones and what it gives each one at the playhead.
// The one time-based part — a layer's keyed weight — is a channel in the Graph editor (#1958), not
// here. Solo and Bake go through the same agent verbs the pane used, so UI == agent still holds.
//
// REF: issue #1988; src/app/StackPanel.tsx; src/timeline/animLayersModel.ts; design board 14d.

import { useMemo, useState, type ReactNode } from 'react';
import { useDagStore } from '../core/dag/store';
import { useSelectionStore } from './stores/selectionStore';
import { useNotificationStore } from './stores/notificationStore';
import { dispatchMutatorFromUI } from './animate/dispatchMutator';
import { usePlayheadWhen } from './animate/usePlayheadFor';
import { StackPanel } from './StackPanel';
import {
  animLayersView,
  bakeDownArgs,
  layerBoneRows,
  layerBonesMove,
  layerToggleArgs,
  type AnimLayerRow,
  type LayerBoneCell,
} from '../timeline/animLayersModel';
import type { PoseLayerParams } from '../nodes/PoseLayer';

export function AnimLayersStack({
  subject,
  belowList,
}: {
  readonly subject: string;
  /** The frame's "Pick a row" line, shown when no layer is picked (#1961). */
  readonly belowList?: ReactNode;
}) {
  const state = useDagStore((s) => s.state);
  const selectedId = useSelectionStore((s) => s.selectedNodeId);
  const view = useMemo(() => animLayersView(state, subject), [state, subject]);
  const baseId = view.base?.id ?? null;
  const all = useMemo(
    () => [...view.rows, ...(view.base ? [view.base] : [])],
    [view.rows, view.base],
  );
  const selectedRow = all.find((r) => r.id === selectedId) ?? null;

  return (
    <div data-testid="anim-layer-stack" className="flex flex-col gap-1.5 px-3 py-1">
      {/* The pose lane, drawn by the shared stack panel — only the layers and rigs above the base.
          The base is locked below (so the generic toolbar never offers to move or delete the
          character's own motion), and the source the base reads (a Skeleton, a clip) is not a layer,
          so it is left out rather than drawn as a "same node" reference row. */}
      <StackPanel
        output={{ node: subject, socket: 'out' }}
        lane="pose"
        testIdPrefix="anim-layer"
        only={(node) => node.id !== baseId && (node.type === 'PoseLayer' || node.type === 'Rig')}
        emptyLabel="No layers above the base yet: + puts one on top, applied last."
      />
      {view.base ? <BaseRow base={view.base} selected={selectedId === view.base.id} /> : null}
      {/* The picked layer's own extras the shared panel has no concept of; else the frame's hint. */}
      {selectedRow && selectedRow.kind === 'layer' && !selectedRow.locked ? (
        <PoseLayerExtras subject={subject} row={selectedRow} />
      ) : (
        belowList
      )}
    </div>
  );
}

/** The locked base: the character's own motion, read off the rest pose. Selecting it keeps the tab
 *  up (it is a member of the stack) but it carries no editable settings. */
function BaseRow({ base, selected }: { readonly base: AnimLayerRow; readonly selected: boolean }) {
  const select = useSelectionStore((s) => s.select);
  return (
    <button
      type="button"
      data-testid="anim-layer-base"
      data-selected={selected}
      aria-pressed={selected}
      onClick={() => select(base.id)}
      title="The character’s own motion, read off the rest pose. A bind replaces it."
      className={`flex items-center gap-2 rounded border border-dashed px-2 py-1 text-left text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
        selected ? 'border-accent bg-accent/10 text-fg' : 'border-border text-fg/80'
      }`}
      style={
        selected
          ? undefined
          : {
              background:
                'repeating-linear-gradient(135deg, rgba(255,255,255,0.02) 0 6px, rgba(255,255,255,0.05) 6px 12px)',
            }
      }
    >
      <span aria-hidden="true">🔒</span>
      <span className="min-w-0 flex-1 truncate">Base · {base.name}</span>
      <span className="font-mono text-[10px] text-fg-dim">locked</span>
    </button>
  );
}

/** The selected layer's pose-only controls (solo, bake down) and its bones at the playhead. */
function PoseLayerExtras({
  subject,
  row,
}: {
  readonly subject: string;
  readonly row: AnimLayerRow;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const params = useDagStore(
    (s) => (s.state.nodes[row.id]?.params ?? null) as Record<string, unknown> | null,
  );

  function toggleSolo() {
    const args = layerToggleArgs(row, 'solo');
    if (!args) return setNotice('This layer cannot be soloed.');
    const verb = row.solo ? 'unsolo' : 'solo';
    const res = dispatchMutatorFromUI('mutator.pose.setPoseLayerState', args, `${verb} pose layer`);
    setNotice(res.ok ? null : `Could not ${verb} ${row.name}: ${res.reason}`);
  }

  function bakeDown() {
    const args = bakeDownArgs(useDagStore.getState().state, subject, row.id);
    if (!args) return setNotice('Pick a layer above the base to bake down.');
    const res = dispatchMutatorFromUI('mutator.animate.bakePose', args, 'bake down pose layers');
    if (!res.ok) return setNotice(`Could not bake down: ${res.reason}`);
    setNotice(null);
    useNotificationStore.getState().notify({
      severity: 'info',
      message: `Baked ${row.name} and the layers under it into a new base; they are muted, not removed.`,
    });
  }

  if (!params) return null;
  return (
    <div
      data-testid="anim-layer-extras"
      className="flex flex-col gap-1.5 border-t border-border pt-1.5"
    >
      <div className="flex items-center gap-1.5 px-1 text-[11px]">
        <button
          type="button"
          data-testid="anim-layer-solo"
          aria-pressed={row.solo}
          onClick={toggleSolo}
          title={
            row.solo
              ? 'Unsolo: the other layers play again'
              : 'Solo: every layer not soloed is silent'
          }
          className={`h-6 rounded border px-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
            row.solo ? 'border-warn text-warn' : 'border-border text-fg-dim hover:text-fg'
          }`}
        >
          {row.solo ? '★ Soloed' : '☆ Solo'}
        </button>
        <button
          type="button"
          data-testid="anim-layer-bake"
          onClick={bakeDown}
          title="Bake this layer and the ones under it into keys on a new base; they are muted, not removed"
          className="h-6 rounded border border-border px-2 text-fg-dim hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Bake down
        </button>
        {notice ? (
          <span data-testid="anim-layer-extras-notice" role="status" className="truncate text-warn">
            {notice}
          </span>
        ) : null}
      </div>
      <LayerBones layerId={row.id} params={params} />
    </div>
  );
}

/** One P / R / S cell: the value the layer gives that part now, or `—` where it leaves it alone. */
function BoneCell({
  label,
  cell,
  testId,
}: {
  readonly label: string;
  readonly cell: LayerBoneCell;
  readonly testId: string;
}) {
  return (
    <span
      data-testid={testId}
      data-set={cell.set}
      data-keyed={cell.keyed}
      title={cell.title}
      className={`flex h-[16px] min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded px-1.5 font-mono text-[10px] ${
        cell.set ? 'bg-muted text-fg' : 'bg-bg text-fg-dim'
      }`}
    >
      <span className="font-semibold text-fg-dim">{label}</span>
      <span className="truncate">{cell.text}</span>
      {cell.keyed ? (
        <span className="ml-auto text-accent" aria-label="keyed">
          ◆
        </span>
      ) : null}
    </span>
  );
}

/**
 * #1927 — the bones the selected layer holds, one line each: P / R / S as the layer gives them at
 * the playhead (read by the layer's own readers, `layerBoneRows`), `—` where it leaves a part alone.
 */
function LayerBones({
  layerId,
  params,
}: {
  readonly layerId: string;
  readonly params: Record<string, unknown>;
}) {
  const layer = useMemo(
    () => ({
      mode: (params.mode as PoseLayerParams['mode'] | undefined) ?? 'override',
      members: (params.members as PoseLayerParams['members'] | undefined) ?? [],
      channels: (params.channels as PoseLayerParams['channels'] | undefined) ?? [],
      ik: params.ik as PoseLayerParams['ik'],
    }),
    [params],
  );
  // Live only while a member plays a key curve (the armature Object's own transform holds still,
  // #1731), so a layer of static values does not re-render on every frame.
  const { seconds } = usePlayheadWhen(layerBonesMove(layer), layerId);
  const view = useMemo(() => layerBoneRows(layer, seconds), [layer, seconds]);
  if (view.kind === 'ik') {
    return (
      <p data-testid="anim-layer-bones-ik" className="px-1 py-1 text-[11px] text-fg-dim">
        {view.note}
      </p>
    );
  }
  return (
    <div data-testid="anim-layer-bones" className="px-1 py-0.5">
      <div className="pb-1 text-[11px] text-fg-dim">
        Bones this layer holds · its values at the playhead, before its mode and weight fold them
      </div>
      {view.rows.length === 0 ? (
        <p data-testid="anim-layer-bones-empty" className="text-[11px] text-fg-dim">
          This layer holds no bones yet, so it changes nothing.
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {view.rows.map((b) => (
            <div
              key={b.bone}
              data-testid={`anim-layer-bone-${b.bone}`}
              className="grid grid-cols-[92px_repeat(3,minmax(0,1fr))] items-center gap-1.5"
            >
              <span
                className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] text-fg"
                title={`${b.bone} · rotation ${b.rotationMode === 'quaternion' ? 'quaternion (w x y z)' : `euler ${b.rotationMode}`}`}
              >
                <span aria-hidden="true">⦿</span>
                <span className="truncate">{b.bone}</span>
              </span>
              <BoneCell label="P" cell={b.position} testId={`anim-layer-bone-${b.bone}-position`} />
              <BoneCell label="R" cell={b.rotation} testId={`anim-layer-bone-${b.bone}-rotation`} />
              <BoneCell label="S" cell={b.scale} testId={`anim-layer-bone-${b.bone}-scale`} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
