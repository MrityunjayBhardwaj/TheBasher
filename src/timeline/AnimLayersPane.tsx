// AnimLayersPane — the drawer's Anim Layers tab: the selected character's pose layers as rows, with a
// lane for each across the time ruler and the playhead running through them (#1956, design board 14d).
//
// A CONTAINER, not a row. The rows show each layer as it is today (name, blend mode, weight, solo,
// mute) and the selected layer's settings are the shared param rows (`ParamRow`), so editing one here
// is editing the layer itself: one source, two views. (Keying the weight from its row keys it inside
// the layer, as everywhere the shared row is drawn: the layer declares where its weight's keys live,
// #1958.) The parts of the
// shared layer row being built on its own track (an influence slider in the row) is NOT drawn
// here. Each layer's lane draws its weight over time, 0 at the bottom to 1 at the top (board 14d's
// WEIGHT 0 → 1 track): a keyed weight as its curve with the keys as dots and the value at the
// playhead, a weight with no keys as one held line. Read only; every point is read by the layer's
// own sampler (`layerWeightCurve`), so the lane draws the weight the fold uses. The selected
// layer's bones and what it gives each one at the playhead are listed under its settings (#1927).
//
// The footer's edits are roads that exist: + Add Layer and Delete are the shared stack edit on the
// Object's pose lane, Bake down is the agent's bake verb at the selected layer, and Mute / Solo are
// the agent's layer-state verb (`mutator.pose.setPoseLayerState`, #1927), so a layer's state changes
// by the same road whether the tab or the agent changes it (animLayersModel). The weight stays the
// shared param row below: that row keys (I and the diamond), which a one-off set would not.
//
// V8: reads DAG state through subscribed selectors; mutates only through dispatchAtomic and the
// mutator seam. The selected row is this pane's own, so picking one never moves the inspector.
//
// REF: issue #1956; design board 14d; src/timeline/animLayersModel.ts.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDagStore } from '../core/dag/store';
import { useSelectionStore } from '../app/stores/selectionStore';
import { useTimeStore } from '../app/stores/timeStore';
import { useNotificationStore } from '../app/stores/notificationStore';
import { dispatchMutatorFromUI } from '../app/animate/dispatchMutator';
import { ParamRow } from '../app/NPanel';
import { LayerRow, ROW_BTN } from '../app/LayerRow';
import { ParamDiamond } from '../app/ParamDiamond';
import { usePlayheadFor, usePlayheadWhen } from '../app/animate/usePlayheadFor';
import { rowView } from '../app/stackPanelModel';
import { uiEvaluatorCache } from '../app/uiEvaluatorCache';
import type { EvalCtx } from '../core/dag/types';
import type { StackNodeRow } from '../app/stackTree';
import { nodeDisplayName } from '../app/sceneTreeWalk';
import { useTimelineSpan } from './timelineSpan';
import {
  addLayerPlan,
  animLayersView,
  bakeDownArgs,
  deleteLayerPlan,
  filterLayerRows,
  laneFraction,
  layerBoneRows,
  layerBonesMove,
  layerToggleArgs,
  layerWeightAt,
  layerWeightCurve,
  moveLayerPlan,
  poseStackRows,
  type LayerMove,
  type AnimLayerRow,
  type LayerBoneCell,
  type LayerToggle,
} from './animLayersModel';
import type { PoseLayerParams } from '../nodes/PoseLayer';

/** The row column's width, as the board draws it. */
export const ANIM_LAYERS_ROW_COLUMN_PX = 360;
/** The gap the lanes keep at the right edge. */
const LANE_RIGHT_PX = 12;
const RULER_PX = 26;
const ROW_PX = 40;
/** The settings a layer is edited by, in the order the row reads them. */
const LAYER_SETTINGS = ['name', 'mode', 'weight', 'solo', 'mute'] as const;

const FOOTER_BTN =
  'h-[22px] rounded border border-border px-2 text-fg hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:text-fg-dim disabled:hover:bg-transparent';

/** A CSS left for a fraction of the lane width (the lanes start after the row column). */
const laneLeft = (t: number) =>
  `calc(${ANIM_LAYERS_ROW_COLUMN_PX}px + (100% - ${ANIM_LAYERS_ROW_COLUMN_PX + LANE_RIGHT_PX}px) * ${t})`;

export function AnimLayersPane() {
  const state = useDagStore((s) => s.state);
  const selectedId = useSelectionStore((s) => s.selectedNodeId);
  const seconds = useTimeStore((s) => s.seconds);
  const { span } = useTimelineSpan();
  const view = useMemo(() => animLayersView(state, selectedId), [state, selectedId]);
  // #1927 — each row is the shared layer row, read through `layerView` at the playhead (read ==
  // render, so a keyed weight shows the weight played now), off the pose lane's stack rows.
  // Through the layers too, not only the character: an armature's own value does not move with
  // time, so a row whose weight is keyed would hold the moment it last drew (its badge said
  // "weight 0" while its lane said 0.50 at the playhead).
  const playhead = usePlayheadFor(view.subject, ...view.rows.map((r) => r.id));
  const ctx = useMemo<EvalCtx>(
    () => ({
      time: { frame: playhead.frame, seconds: playhead.seconds, normalized: playhead.normalized },
    }),
    [playhead.frame, playhead.seconds, playhead.normalized],
  );
  const stackRows = useMemo(
    () => (view.subject ? poseStackRows(state, view.subject) : new Map()),
    [state, view.subject],
  );
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // #1927 — PageUp / PageDown (Shift: to the top / bottom) move the picked layer while the pointer is
  // over the layer list, as Blender's NLA editor moves tracks over its track region. Not while a
  // field is being typed in: there the keys belong to the field.
  const hovered = useRef(false);
  const moveRef = useRef<(where: LayerMove) => void>(() => undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!hovered.current || (e.key !== 'PageUp' && e.key !== 'PageDown')) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      e.preventDefault();
      const up = e.key === 'PageUp';
      moveRef.current(e.shiftKey ? (up ? 'top' : 'bottom') : up ? 'up' : 'down');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const rows = useMemo(() => filterLayerRows(view.rows, filter), [view.rows, filter]);
  const all = [...view.rows, ...(view.base ? [view.base] : [])];
  // The picked row, while it is still a row here; else the top layer, else the base.
  const current = all.find((r) => r.id === picked) ?? all[0] ?? null;

  if (view.empty !== null || view.subject === null) {
    return (
      <div
        data-testid="anim-layers-empty"
        data-reason={view.empty ?? 'nothing-selected'}
        className="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-xs text-fg-dim"
      >
        {view.empty === 'not-a-character' && selectedId ? (
          <>
            <span>{nodeDisplayName(state.nodes, selectedId)} has no pose layers.</span>
            <span>Pose layers sit on a character’s armature: select a character to see them.</span>
          </>
        ) : (
          <span>Select a character to see its pose layers.</span>
        )}
      </div>
    );
  }
  const subject = view.subject;
  const t = laneFraction(seconds, span);

  const run = (
    ops: Parameters<ReturnType<typeof useDagStore.getState>['dispatchAtomic']>[0],
    label: string,
  ) => useDagStore.getState().dispatchAtomic(ops, 'user', label);

  function onAdd() {
    const plan = addLayerPlan(useDagStore.getState().state, subject);
    if (!plan.ok) return setNotice(plan.reason);
    setNotice(null);
    run(plan.ops, 'add pose layer');
    setPicked(plan.nodeId);
  }

  function onDelete() {
    if (!current) return;
    const plan = deleteLayerPlan(useDagStore.getState().state, subject, current.id);
    if (!plan.ok) return setNotice(plan.reason);
    setNotice(null);
    run(plan.ops, 'delete pose layer');
    setPicked(null);
  }

  function onBakeDown() {
    if (!current) return;
    const args = bakeDownArgs(useDagStore.getState().state, subject, current.id);
    if (!args) return setNotice('Pick a layer above the base to bake down.');
    const res = dispatchMutatorFromUI('mutator.animate.bakePose', args, 'bake down pose layers');
    if (!res.ok) {
      setNotice(`Could not bake down: ${res.reason}`);
      return;
    }
    setNotice(null);
    useNotificationStore.getState().notify({
      severity: 'info',
      message: `Baked ${current.name} and the layers under it into a new base; they are muted, not removed.`,
    });
    setPicked(null);
  }

  // One road for ▲ ▼ and the keys: the planner's move, through the model (`moveLayerPlan`).
  function onMove(where: LayerMove, row: AnimLayerRow | null = current) {
    if (!row) return;
    const plan = moveLayerPlan(useDagStore.getState().state, subject, row.id, where);
    if (!plan.ok) return setNotice(plan.reason);
    setNotice(null);
    run(plan.ops, 'move pose layer');
    setPicked(row.id);
  }
  moveRef.current = (where) => onMove(where);

  // The footer flips the picked layer; a row's eye and S chip flip their own row. One road either
  // way: the agent's layer-state verb (#1927).
  function onToggle(field: LayerToggle, row: AnimLayerRow | null = current) {
    if (!row) return;
    const args = layerToggleArgs(row, field);
    if (!args) return setNotice('Pick a layer above the base to mute or solo it.');
    const verb = field === 'mute' ? (row.mute ? 'unmute' : 'mute') : row.solo ? 'unsolo' : 'solo';
    const res = dispatchMutatorFromUI('mutator.pose.setPoseLayerState', args, `${verb} pose layer`);
    if (!res.ok) return setNotice(`Could not ${verb} ${row.name}: ${res.reason}`);
    setNotice(null);
  }

  const lanesHeight = RULER_PX + (rows.length + 1) * ROW_PX;
  const canToggle = current !== null && current.kind === 'layer' && !current.locked;
  const canDelete = current !== null && !current.locked;
  const canBake = current !== null && current.kind === 'layer' && !current.locked;

  return (
    <div data-testid="anim-layers" className="flex min-w-0 flex-1 flex-col text-xs">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3">
        <span data-testid="anim-layers-subject" className="font-semibold text-fg">
          {nodeDisplayName(state.nodes, subject)}
        </span>
        <span className="text-fg-dim">pose layers · top row applied last</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          data-testid="anim-layers-list"
          className="relative"
          style={{ height: lanesHeight }}
          onMouseEnter={() => (hovered.current = true)}
          onMouseLeave={() => (hovered.current = false)}
        >
          {/* The ruler row: the filter over the rows, the time ruler over the lanes. */}
          <div
            className="absolute left-0 top-0 flex items-center border-b border-r border-border px-2.5"
            style={{ width: ANIM_LAYERS_ROW_COLUMN_PX, height: RULER_PX }}
          >
            <input
              type="text"
              data-testid="anim-layers-filter"
              aria-label="Filter layers"
              placeholder="Filter layers"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-5 w-full rounded border border-border bg-bg px-2 text-[11.5px] text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            />
          </div>
          <Ruler span={span} />

          {rows.map((row, i) => (
            <LayerBand
              key={row.id}
              row={row}
              stackRow={stackRows.get(row.id) ?? null}
              ctx={ctx}
              span={span}
              seconds={seconds}
              top={RULER_PX + i * ROW_PX}
              selected={current?.id === row.id}
              onPick={() => setPicked(row.id)}
              onToggle={(field) => onToggle(field, row)}
              onMove={(where) => onMove(where, row)}
            />
          ))}
          <BaseBand
            base={view.base}
            source={view.source}
            top={RULER_PX + rows.length * ROW_PX}
            selected={view.base !== null && current?.id === view.base.id}
            onPick={() => view.base && setPicked(view.base.id)}
            emptyNote={
              view.rows.length === 0
                ? 'No layers above the base yet: + Add Layer puts one on top.'
                : rows.length === 0
                  ? 'No layer matches the filter.'
                  : null
            }
          />

          <div
            data-testid="anim-layers-playhead"
            data-t={t.toFixed(4)}
            aria-hidden="true"
            className="pointer-events-none absolute top-0 w-0.5 bg-fg"
            style={{ left: laneLeft(t), height: lanesHeight }}
          />
        </div>

        {current ? <LayerSettings row={current} /> : null}
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border bg-bg-2 px-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="anim-layers-add"
            className={FOOTER_BTN}
            disabled={!view.canAdd}
            title="A new layer on top: applied last, over everything under it"
            onClick={onAdd}
          >
            + Add Layer
          </button>
          <button
            type="button"
            data-testid="anim-layers-bake"
            className={FOOTER_BTN}
            disabled={!canBake}
            title="Bake this layer and the ones under it into keys on a new base; they are muted, not removed"
            onClick={onBakeDown}
          >
            Bake down
          </button>
          <button
            type="button"
            data-testid="anim-layers-mute"
            className={FOOTER_BTN}
            disabled={!canToggle}
            aria-pressed={canToggle ? current.mute : undefined}
            title={
              canToggle
                ? current.mute
                  ? 'Unmute the selected layer: it plays again'
                  : 'Mute the selected layer: it is bypassed, kept'
                : 'Pick a layer above the base to mute it'
            }
            onClick={() => onToggle('mute')}
          >
            {canToggle && current.mute ? 'Unmute' : 'Mute'}
          </button>
          <button
            type="button"
            data-testid="anim-layers-solo"
            className={FOOTER_BTN}
            disabled={!canToggle}
            aria-pressed={canToggle ? current.solo : undefined}
            title={
              canToggle
                ? current.solo
                  ? 'Unsolo the selected layer'
                  : 'Solo the selected layer: every layer not soloed is silent'
                : 'Pick a layer above the base to solo it'
            }
            onClick={() => onToggle('solo')}
          >
            {canToggle && current.solo ? 'Unsolo' : 'Solo'}
          </button>
          <button
            type="button"
            data-testid="anim-layers-delete"
            className={FOOTER_BTN}
            disabled={!canDelete}
            title={current?.locked ? 'The base is locked' : 'Delete the selected layer'}
            onClick={onDelete}
          >
            Delete
          </button>
        </div>
        {notice ? (
          <span data-testid="anim-layers-notice" role="status" className="truncate text-warn">
            {notice}
          </span>
        ) : (
          <span className="truncate text-fg-dim">Pick a row to edit its layer below.</span>
        )}
      </div>
    </div>
  );
}

function Ruler({ span }: { span: number }) {
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div
      data-testid="anim-layers-ruler"
      className="absolute top-0 border-b border-border"
      style={{ left: ANIM_LAYERS_ROW_COLUMN_PX, right: LANE_RIGHT_PX, height: RULER_PX }}
    >
      {ticks.map((f) => (
        <span
          key={f}
          className="absolute top-2 font-mono text-[10.5px] tabular-nums text-fg-dim"
          style={f === 1 ? { right: 3 } : { left: f === 0 ? 3 : `${f * 100}%` }}
        >
          {(span * f).toFixed(1)}
        </span>
      ))}
      {/* #1927 — what the lanes draw, as board 14d labels it: each layer's weight, 0 to 1. */}
      <span className="absolute right-[76px] top-px text-[9.5px] font-semibold tracking-wide text-fg-mute">
        WEIGHT 0 → 1
      </span>
    </div>
  );
}

function Band({
  testId,
  top,
  height = ROW_PX,
  selected,
  head,
  lane,
}: {
  testId: string;
  top: number;
  height?: number;
  selected: boolean;
  head: ReactNode;
  lane: ReactNode;
}) {
  return (
    <>
      <div
        className={`absolute inset-x-0 border-b border-border/40 ${selected ? 'bg-accent/10' : ''}`}
        style={{ top, height }}
      />
      <div
        data-testid={testId}
        data-selected={selected}
        className="absolute left-0 flex items-center gap-1.5 overflow-hidden border-r border-border px-2.5"
        style={{ top, height, width: ANIM_LAYERS_ROW_COLUMN_PX }}
      >
        {head}
      </div>
      <div
        className="absolute flex items-center overflow-hidden pl-2.5"
        style={{ top, height, left: ANIM_LAYERS_ROW_COLUMN_PX, right: LANE_RIGHT_PX }}
      >
        {lane}
      </div>
    </>
  );
}

function LayerBand({
  row,
  stackRow,
  ctx,
  span,
  seconds,
  top,
  selected,
  onPick,
  onToggle,
  onMove,
}: {
  row: AnimLayerRow;
  stackRow: StackNodeRow | null;
  ctx: EvalCtx;
  span: number;
  seconds: number;
  top: number;
  selected: boolean;
  onPick: () => void;
  onToggle: (field: LayerToggle) => void;
  onMove: (where: LayerMove) => void;
}) {
  const state = useDagStore((s) => s.state);
  const layer = row.kind === 'layer';
  return (
    <Band
      testId={`anim-layers-row-${row.id}`}
      top={top}
      selected={selected}
      head={
        stackRow ? (
          // The shared row (#1927, design board 14d): what a layer is, as the stack panel draws it.
          // The lanes add what only they hold: solo, and the key dot, since the weight is keyed here.
          <div className="min-w-0 flex-1">
            <LayerRow
              prefix="anim-layers-layer"
              rowKey={row.id}
              nodeId={row.id}
              view={rowView(state, stackRow, ctx, uiEvaluatorCache)}
              active={selected}
              onSelect={onPick}
              onMute={layer ? () => onToggle('mute') : null}
            >
              {layer ? (
                <>
                  {/* The picked row's ▲ ▼, as the stack panel's selected row has them: up is
                      later, applied after (#1927). */}
                  {selected ? (
                    <>
                      <button
                        type="button"
                        data-testid={`anim-layers-up-${row.id}`}
                        className={ROW_BTN}
                        title="Move up: applied later (PageUp; Shift+PageUp to the top)"
                        onClick={() => onMove('up')}
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        data-testid={`anim-layers-down-${row.id}`}
                        className={ROW_BTN}
                        title="Move down: applied earlier (PageDown; Shift+PageDown to the bottom)"
                        onClick={() => onMove('down')}
                      >
                        ▼
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    data-testid={`anim-layers-solo-${row.id}`}
                    aria-pressed={row.solo}
                    className={`${ROW_BTN} ${row.solo ? 'border-warn text-warn' : ''}`}
                    title={
                      row.solo
                        ? 'Unsolo: the other layers play again'
                        : 'Solo: every layer not soloed is silent'
                    }
                    aria-label="Solo"
                    onClick={() => onToggle('solo')}
                  >
                    ★
                  </button>
                  <ParamDiamond
                    nodeId={row.id}
                    paramPath="weight"
                    value={row.weight ?? 1}
                    testid={`anim-layers-key-${row.id}`}
                  />
                </>
              ) : null}
            </LayerRow>
          </div>
        ) : (
          <button
            type="button"
            onClick={onPick}
            className="min-w-0 flex-1 truncate text-left text-fg"
          >
            {row.name}
          </button>
        )
      }
      lane={
        layer ? (
          <WeightLane row={row} span={span} seconds={seconds} />
        ) : (
          <span
            data-testid={`anim-layers-lane-${row.id}`}
            data-keyed={false}
            className="truncate text-[11px] text-fg-dim"
          >
            A Rig: the layers it holds are inside it.
          </span>
        )
      }
    />
  );
}

/** The lane's inset above and below the weight track, so a 0 or a 1 is not drawn on the band edge. */
const TRACK_INSET_PX = 6;

/**
 * #1927 — a layer's weight over the lane's span, 0 at the bottom and 1 at the top (board 14d): a
 * keyed weight as its curve, its keys as dots and the value at the playhead; a weight with no keys
 * as one held line. Read only. The x of every point is `laneFraction`, the mapping the ruler and
 * the playhead use, so a key under the playhead is drawn under it.
 */
function WeightLane({ row, span, seconds }: { row: AnimLayerRow; span: number; seconds: number }) {
  const params = useDagStore((s) => s.state.nodes[row.id]?.params ?? null);
  const curve = useMemo(() => layerWeightCurve(params, span), [params, span]);
  const now = layerWeightAt(params, seconds);
  const t = laneFraction(seconds, span);
  const y = (w: number) =>
    `calc(${TRACK_INSET_PX}px + (100% - ${2 * TRACK_INSET_PX}px) * ${1 - w})`;
  const label = curve.keyed ? `${now.toFixed(2)} at playhead` : `${now.toFixed(2)} · held`;
  const keys = `${row.weightKeys} key${row.weightKeys === 1 ? '' : 's'}`;
  return (
    <div
      data-testid={`anim-layers-lane-${row.id}`}
      data-keyed={curve.keyed}
      className="absolute inset-0"
      title={
        curve.keyed
          ? `Weight keyed (${keys}), drawn 0 at the bottom to 1 at the top; Curves edits it.`
          : 'Weight held: not keyed over time.'
      }
    >
      <svg
        data-testid={`anim-layers-weight-curve-${row.id}`}
        className="absolute inset-x-0 overflow-visible"
        style={{
          top: TRACK_INSET_PX,
          bottom: TRACK_INSET_PX,
          height: `calc(100% - ${2 * TRACK_INSET_PX}px)`,
        }}
        width="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <polyline
          points={curve.points.map((p) => `${p.t * 100},${(1 - p.weight) * 100}`).join(' ')}
          fill="none"
          stroke="currentColor"
          strokeWidth={curve.keyed ? 2 : 1.5}
          vectorEffect="non-scaling-stroke"
          strokeOpacity={curve.keyed ? 1 : 0.6}
          className="text-accent"
        />
      </svg>
      {curve.keys.map((k) => (
        <span
          key={k.seconds}
          data-testid={`anim-layers-weight-key-${row.id}`}
          data-seconds={k.seconds}
          data-weight={k.weight.toFixed(4)}
          aria-hidden="true"
          className="absolute h-[8px] w-[8px] -translate-x-1/2 -translate-y-1/2 rotate-45 bg-warn"
          style={{ left: `${k.t * 100}%`, top: y(k.weight) }}
        />
      ))}
      <span
        data-testid={`anim-layers-weight-value-${row.id}`}
        className="pointer-events-none absolute -translate-y-1/2 whitespace-nowrap rounded bg-bg/80 px-1 font-mono text-[10px] text-accent"
        style={{
          top: `calc(${TRACK_INSET_PX}px + (100% - ${2 * TRACK_INSET_PX}px) * ${Math.min(0.85, Math.max(0.15, 1 - now))})`,
          ...(t > 0.75
            ? { right: `calc(${(1 - t) * 100}% + 8px)` }
            : { left: `calc(${t * 100}% + 8px)` }),
        }}
      >
        {curve.keyed ? `${label} · ${keys}` : label}
      </span>
    </div>
  );
}

function BaseBand({
  base,
  source,
  top,
  selected,
  onPick,
  emptyNote,
}: {
  base: AnimLayerRow | null;
  source: string | null;
  top: number;
  selected: boolean;
  onPick: () => void;
  emptyNote: string | null;
}) {
  const label = base
    ? `Base · ${base.name}`
    : source
      ? `Source · ${source}`
      : 'Nothing poses it yet';
  return (
    <Band
      testId="anim-layers-base"
      top={top}
      selected={selected}
      head={
        <button
          type="button"
          onClick={onPick}
          disabled={!base}
          aria-pressed={selected}
          className="flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded border border-dashed border-border px-1.5 text-left text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default"
          style={{
            background:
              'repeating-linear-gradient(135deg, rgba(255,255,255,0.02) 0 6px, rgba(255,255,255,0.05) 6px 12px)',
          }}
        >
          <span className="w-4 shrink-0 text-center" aria-hidden="true">
            🔒
          </span>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <span className="font-mono text-[10.5px] text-fg-dim">locked</span>
        </button>
      }
      lane={
        <span className="truncate text-[11px] text-fg-dim">
          {emptyNote ??
            (base
              ? 'The character’s own motion, read off the rest pose. A bind replaces it.'
              : 'What the layers above play on.')}
        </span>
      }
    />
  );
}

/**
 * The selected layer's settings: the shared param rows, so an edit here is the layer's own; then the
 * bones it holds with what it gives each one at the playhead (#1927, design board 14d).
 */
function LayerSettings({ row }: { row: AnimLayerRow }) {
  const params = useDagStore(
    (s) => (s.state.nodes[row.id]?.params ?? null) as Record<string, unknown> | null,
  );
  if (!params) return null;
  return (
    <div data-testid="anim-layers-settings" className="border-t border-border bg-bg-2 py-1">
      <div className="flex items-center gap-2 px-3 py-1 text-[11px] text-fg-dim">
        <span className="font-semibold text-fg">{row.name}</span>
        <span>— selected {row.kind === 'rig' ? 'Rig' : 'layer'}</span>
      </div>
      {row.kind === 'layer' ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2">
            {LAYER_SETTINGS.filter((key) => key in params).map((key) => (
              <ParamRow key={key} nodeId={row.id} paramPath={key} value={params[key]} />
            ))}
          </div>
          <LayerBones layerId={row.id} params={params} />
        </>
      ) : (
        <p className="px-3 py-1 text-[11px] text-fg-dim">
          Open it in Nodes to see the layers inside.
        </p>
      )}
    </div>
  );
}

/** One P / R / S cell: the value the layer gives that part now, or `—` where it leaves it alone. */
function BoneCell({ label, cell, testId }: { label: string; cell: LayerBoneCell; testId: string }) {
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
 * #1927 — the bones the selected layer holds, one line each: P / R / S as the layer gives them at the
 * playhead (read by the layer's own readers, `layerBoneRows`), `—` where it leaves a part alone.
 */
function LayerBones({ layerId, params }: { layerId: string; params: Record<string, unknown> }) {
  const layer = useMemo(
    () => ({
      mode: (params.mode as PoseLayerParams['mode'] | undefined) ?? 'override',
      members: (params.members as PoseLayerParams['members'] | undefined) ?? [],
      channels: (params.channels as PoseLayerParams['channels'] | undefined) ?? [],
      ik: params.ik as PoseLayerParams['ik'],
    }),
    [params],
  );
  // Live only while a member plays a key curve: the armature Object's own playhead (the rows' `ctx`)
  // holds still, since a pose moves its bones and not its own transform (#1731), and a layer of
  // static values reads the same at every time, so it does not re-render on every frame.
  const { seconds } = usePlayheadWhen(layerBonesMove(layer), layerId);
  const view = useMemo(() => layerBoneRows(layer, seconds), [layer, seconds]);
  if (view.kind === 'ik') {
    return (
      <p data-testid="anim-layers-bones-ik" className="px-3 py-1 text-[11px] text-fg-dim">
        {view.note}
      </p>
    );
  }
  return (
    <div data-testid="anim-layers-bones" className="px-3 py-1">
      <div className="pb-1 text-[11px] text-fg-dim">
        Bones this layer holds · its values at the playhead, before its mode and weight fold them
      </div>
      {view.rows.length === 0 ? (
        <p data-testid="anim-layers-bones-empty" className="text-[11px] text-fg-dim">
          This layer holds no bones yet, so it changes nothing.
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {view.rows.map((b) => (
            <div
              key={b.bone}
              data-testid={`anim-layers-bone-${b.bone}`}
              className="grid grid-cols-[104px_repeat(3,minmax(0,1fr))] items-center gap-1.5"
            >
              <span
                className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] text-fg"
                title={`${b.bone} · rotation ${b.rotationMode === 'quaternion' ? 'quaternion (w x y z)' : `euler ${b.rotationMode}`}`}
              >
                <span aria-hidden="true">⦿</span>
                <span className="truncate">{b.bone}</span>
              </span>
              <BoneCell
                label="P"
                cell={b.position}
                testId={`anim-layers-bone-${b.bone}-position`}
              />
              <BoneCell
                label="R"
                cell={b.rotation}
                testId={`anim-layers-bone-${b.bone}-rotation`}
              />
              <BoneCell label="S" cell={b.scale} testId={`anim-layers-bone-${b.bone}-scale`} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
