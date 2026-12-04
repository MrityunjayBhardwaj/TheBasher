// StackPanel — one panel that draws any stack the translator builds, and edits it (#1817).
//
// Whatever lane it shows (modifiers, constraints, materials, effects), it reads the same tree
// (`stackOf`) and writes through the same edits (`planStackEdit`), so the lanes look and behave
// alike, and the panel holds nothing of its own but which groups are open:
//   - rows read last applied on top (the user's rule, 2026-11-22, superseding 2026-11-09's first
//     applied on top): a node's main input is drawn below it, so the run's output is the top row;
//     every other input is a group under it that opens and closes, and says how many rows it holds
//     while closed;
//   - a "same as" row jumps to the node's full row, opening what it sits in;
//   - a template opens in place, and says that an edit inside reaches every instance;
//   - a row shows its mute when its type has one, and any param a wired input overrides;
//   - add, delete, duplicate, move, drag into or out of a group, reorder a list's routes, mute and
//     make unique each run one edit, and a refused edit says why on the panel;
//   - rows are quiet (#1894 S2, the layout #1805 describes): an icon, the name, a badge only for an
//     amount or mode that is not its default, and the eye. The edits (up, down, add, duplicate,
//     delete) are a toolbar on the selected row alone, and what the selected row holds that its
//     own settings don't (its type, what else reads it, exposed and overridden params) is drawn
//     under the list.
//
// It grew out of `OperatorStackRows.tsx` (#312), the shared row the four stacks had: the same look
// and buttons, over a tree instead of a list. #1818 moved all four onto it and removed those rows:
// the modifier and material stacks (src/app/DataStackCards.tsx), the constraint stack
// (`ConstraintStackCard` below) and the driver stacks (src/app/DriverStackControls.tsx), which
// have no wires and come in as a `chain` the translator reads from their `order`.
//
// REF: issue #1817 and the mockup on #1815; src/app/stackPanelModel.ts; src/app/stackEdit.ts.

import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useDagStore } from '../core/dag/store';
import type { EvalCtx, Node, NodeRef } from '../core/dag/types';
import { usePlayheadFor } from './animate/usePlayheadFor';
import { useSelectionStore } from './stores/selectionStore';
import type { DagState } from '../core/dag/state';
import { planStackEdit, type StackEdit, type StackEditPlan, type StackPlace } from './stackEdit';
import {
  emptySockets,
  freshId,
  groupLabel,
  MIX_NONE_TEXT,
  mixOf,
  nameOf,
  nodeIdOfKey,
  offersAt,
  openPaths,
  rowCount,
  rowOfKey,
  rowView,
  stackObjectOf,
  type MixView,
  type Offer,
  type RowView,
} from './stackPanelModel';
import { stackOf, type StackGroup, type StackNodeRow, type StackRow } from './stackTree';
import { uiEvaluatorCache } from './uiEvaluatorCache';
import { ParamDiamond } from './ParamDiamond';
import { useAnimatableField } from './animate/useAnimatableField';
import { keyParamFromTransient } from './animate/autoKeyCommit';
import { KEY_ROW_ATTR, ROW_KEY_ATTR, useRowKeyer, type RowKeyResult } from './animate/rowKey';

const BTN =
  'rounded border border-border px-1.5 py-0.5 text-fg hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:hover:border-border disabled:hover:text-fg';
const CHIP =
  'rounded border border-dashed border-border px-1.5 py-0.5 text-fg-dim hover:border-accent hover:text-accent';

export interface StackPanelProps {
  /** The output whose stack this is: it draws last, as what is applied last. */
  readonly output: NodeRef;
  /** Prefixes every data-testid. */
  readonly testIdPrefix?: string;
  /**
   * Show one lane of `output`: only the groups on this socket of the top row, which itself is not
   * drawn. The view stays rooted at `output`, so a row can still go on top of the lane's top row.
   */
  readonly lane?: string;
  /**
   * Show only the lane's own rows whose node passes (#1818): the Modifiers and Material cards share
   * one data lane, and each shows its own operators while the other's pass through, still in place.
   * What hangs under a shown row is drawn whole.
   */
  readonly only?: (node: Node) => boolean;
  /** What "+" offers, narrowed and ordered for this card. */
  readonly shapeOffers?: (offers: Offer[]) => Offer[];
  /** Said when the lane shows no rows. */
  readonly emptyLabel?: string;
  /**
   * False when nothing this card offers can go on the lane at all (a camera has no geometry to
   * reshape): then it shows no "+ add", rather than one whose menu is always empty.
   */
  readonly canAdd?: boolean;
  /**
   * A lane with no wires, read as a chain by the translator (#1818): drivers are drawn, not
   * rewired (decided 2026-11-05). Its rows are drawn in place of the wired tree under `output`, as
   * one flat run, and its edits are written by `plan` (field writes, not wires). No drag: a row of
   * such a lane has no group to go into.
   */
  readonly chain?: {
    readonly rows: readonly StackRow[];
    readonly plan: (state: DagState, edit: StackEdit) => StackEditPlan;
  };
  /** What a row reads as, where its node's name says too little (every driver is a ParamDriver). */
  readonly nameOf?: (state: DagState, nodeId: string) => string;
}

/** The Constraints card: the constraints lane of the selected object, or of a selected step's. */
export function ConstraintStackCard({ nodeId }: { readonly nodeId: string }) {
  const object = useDagStore((s) => stackObjectOf(s.state, nodeId));
  const output = useMemo(() => ({ node: object, socket: 'out' }), [object]);
  return <StackPanel output={output} lane="constraints" testIdPrefix="constraint-chain" />;
}

/** Where ▲ and ▼ move a row to, in the tree's order; null where it cannot go. */
interface Steps {
  readonly up: number | null;
  readonly down: number | null;
}

/** The key a template row's inside opens and closes by. */
const insideKey = (row: StackNodeRow) => `${row.key}:inside`;

export function StackPanel({
  output,
  testIdPrefix = 'stack',
  lane,
  only,
  shapeOffers,
  emptyLabel,
  canAdd = true,
  chain,
  nameOf: labelOf,
}: StackPanelProps) {
  const state = useDagStore((s) => s.state);
  const selectedNodeId = useSelectionStore((s) => s.selectedNodeId);
  const select = useSelectionStore((s) => s.select);
  const rows = useMemo(() => (chain ? chain.rows : stackOf(state, output)), [chain, state, output]);
  const paths = useMemo(() => openPaths(rows), [rows]);
  // The playhead the row model reads folded values at, so a keyed/driven influence shows what
  // renders (read == render). Subscribed only while the stack's object value can move (#1731).
  const { frame, seconds, normalized } = usePlayheadFor(output.node);
  const ctx = useMemo<EvalCtx>(
    () => ({ time: { frame, seconds, normalized } }),
    [frame, seconds, normalized],
  );

  // Groups are open and template insides closed until a person says otherwise: `flipped` holds
  // the keys they have toggled away from that.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ place: StackPlace; offers: Offer[]; at: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  const isOpen = (key: string, byDefault: boolean) => flipped.has(key) !== byDefault;
  const toggle = (key: string) =>
    setFlipped((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useEffect(() => {
    if (!focus) return;
    const el = document.querySelector(`[data-row-key="${CSS.escape(focus)}"]`);
    (el as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
    setFocus(null);
  }, [focus]);

  const p = testIdPrefix;
  // The selected row's read, caught while the list draws, so its settings can go under the list.
  let picked: { row: StackNodeRow; view: RowView } | null = null;

  function run(edit: StackEdit, what: string): boolean {
    const now = useDagStore.getState().state;
    const plan = chain ? chain.plan(now, edit) : planStackEdit(now, output, edit);
    if (!plan.ok) {
      setNotice(plan.reason);
      return false;
    }
    setNotice(null);
    setMenu(null);
    if (plan.ops.length > 0) useDagStore.getState().dispatchAtomic(plan.ops, 'user', what);
    // A deleted row that was selected leaves the selection on the stack's own node, not on a node
    // that is gone.
    if (edit.kind === 'delete') {
      const gone = nodeIdOfKey(rows, edit.row);
      const after = useDagStore.getState().state;
      if (gone && selectedNodeId === gone && !after.nodes[gone]) select(output.node);
    }
    return true;
  }

  /**
   * Makes the row's amount keyable — through the planner, which gives a wrapped step its small
   * nodes even at 1 — and keys it at the playhead (#1845's I over the mix bar). The row is read
   * again after the edit: the amount's holder exists only from then.
   */
  function keyMix(key: string): RowKeyResult {
    if (!run({ kind: 'mix', row: key, keyable: true }, 'make the mix keyable')) {
      return { ok: false, reason: 'This mix cannot be keyed.' };
    }
    const after = useDagStore.getState().state;
    const row = rowOfKey(chain ? chain.rows : stackOf(after, output), key);
    const mix = row?.kind === 'node' ? mixOf(after, row, ctx, uiEvaluatorCache) : null;
    if (mix?.kind === 'none' || !mix?.at) return { ok: false, reason: 'This mix cannot be keyed.' };
    return keyParamFromTransient(mix.at.nodeId, mix.at.param, 1);
  }

  function openMenu(place: StackPlace, at: string) {
    if (menu?.at === at) return setMenu(null);
    const all = offersAt(useDagStore.getState().state, output, place);
    const offers = shapeOffers ? shapeOffers(all) : all;
    setNotice(offers.length === 0 ? 'Nothing can go there.' : null);
    setMenu(offers.length > 0 ? { place, offers, at } : null);
  }

  function add(type: string) {
    if (!menu) return;
    const now = useDagStore.getState().state;
    const nodeId = freshId(now, type);
    // The selection stays where it is, as the old stacks' "+ Add" leaves it: selecting the new
    // node would move the inspector to it, and the panel out from under the person's hand.
    run({ kind: 'add', nodeId, nodeType: type, place: menu.place }, 'stack: add');
  }

  /** A copy of the row on top of it, which becomes the selection, as Blender's Duplicate does. */
  function duplicate(row: StackNodeRow) {
    const nodeId = freshId(useDagStore.getState().state, row.nodeType);
    run({ kind: 'duplicate', row: row.key, nodeId }, 'stack: duplicate');
    if (useDagStore.getState().state.nodes[nodeId]) select(nodeId);
  }

  /** Shows a node's full row: opens every group it sits in, selects it and scrolls to it. */
  function jumpTo(nodeId: string) {
    const path = paths.get(nodeId) ?? [];
    setFlipped((prev) => {
      const next = new Set(prev);
      for (const key of path) {
        const byDefault = !key.endsWith(':inside');
        if (next.has(key) === byDefault) {
          if (byDefault) next.delete(key);
          else next.add(key);
        }
      }
      return next;
    });
    select(nodeId);
    setFocus(nodeId);
  }

  const dropOn = (place: StackPlace) => ({
    onDragOver: (e: DragEvent) => {
      if (dragging) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const row = dragging ?? e.dataTransfer?.getData('text/plain');
      setDragging(null);
      if (row) run({ kind: 'regroup', row, place }, 'stack: move into group');
    },
  });

  function menuFor(at: string): ReactNode {
    if (menu?.at !== at) return null;
    return (
      <div
        data-testid={`${p}-menu`}
        className="ml-4 flex flex-wrap gap-1 rounded border border-border bg-bg-2 p-1"
      >
        {menu.offers.map((o) => (
          <button
            key={o.type}
            type="button"
            data-testid={`${p}-offer-${o.type}`}
            className={BTN}
            onClick={() => add(o.type)}
          >
            {o.label}
          </button>
        ))}
      </div>
    );
  }

  function renderGroup(owner: StackNodeRow, group: StackGroup, named: string | null): ReactNode {
    // Under a name, every row is the named object's: shown, not edited here.
    const under = named ?? (group.reference ? (group.rows[0]?.nodeId ?? null) : null);
    const open = isOpen(group.key, true);
    const list = group.index !== null;
    const routes = list ? owner.groups.filter((g) => g.socket === group.socket).length : 0;
    return (
      <div key={group.key} className="ml-3 border-l border-border pl-1.5">
        <div
          data-testid={`${p}-group-${group.key}`}
          className="flex items-center gap-1 text-fg-dim"
          {...(named ? {} : dropOn({ route: { owner: owner.key, socket: group.socket } }))}
        >
          <button
            type="button"
            data-testid={`${p}-toggle-${group.key}`}
            aria-expanded={open}
            onClick={() => toggle(group.key)}
            className="flex-1 truncate text-left hover:text-fg"
          >
            {open ? '▾' : '▸'} {groupLabel(group)}
            <span> · {group.wireType}</span>
            {group.reference ? <span> · by name ({group.reference})</span> : null}
            {group.active ? <span className="text-accent"> · active</span> : null}
            {open ? null : (
              <span data-testid={`${p}-count-${group.key}`}>
                {' '}
                · {rowCount(group.rows)} node{rowCount(group.rows) === 1 ? '' : 's'}
              </span>
            )}
          </button>
          {list && !named ? (
            <>
              <button
                type="button"
                data-testid={`${p}-route-up-${group.key}`}
                className={BTN}
                disabled={group.index === 0}
                title="Earlier in the list"
                onClick={() =>
                  run(
                    {
                      kind: 'reorderRoutes',
                      row: owner.key,
                      socket: group.socket,
                      from: group.index!,
                      to: group.index! - 1,
                    },
                    'stack: reorder routes',
                  )
                }
              >
                ▲
              </button>
              <button
                type="button"
                data-testid={`${p}-route-down-${group.key}`}
                className={BTN}
                disabled={group.index === routes - 1}
                title="Later in the list"
                onClick={() =>
                  run(
                    {
                      kind: 'reorderRoutes',
                      row: owner.key,
                      socket: group.socket,
                      from: group.index!,
                      to: group.index! + 1,
                    },
                    'stack: reorder routes',
                  )
                }
              >
                ▼
              </button>
            </>
          ) : null}
        </div>
        {open ? renderRun(group.rows, under) : null}
      </div>
    );
  }

  function renderNode(row: StackNodeRow, steps: Steps, named: string | null): ReactNode {
    const editable = named === null;
    const read = rowView(state, row, ctx, uiEvaluatorCache);
    const view = labelOf ? { ...read, name: labelOf(state, row.nodeId) } : read;
    const active = row.nodeId === selectedNodeId;
    if (active && !picked) picked = { row, view };
    const empty = emptySockets(state, row);
    const inside = row.template ? isOpen(insideKey(row), false) : false;
    const addAt = `${row.key}:above`;
    return (
      <div key={row.key} className="flex flex-col gap-0.5">
        <div
          data-testid={`${p}-row-${row.key}`}
          data-row-key={row.nodeId}
          draggable={editable && !chain}
          onDragStart={(e) => {
            setDragging(row.key);
            e.dataTransfer?.setData('text/plain', row.key);
          }}
          onDragEnd={() => setDragging(null)}
          {...(editable && !chain ? dropOn({ above: row.key }) : {})}
          className={`group flex items-center gap-1 rounded border px-1 py-0.5 ${
            active ? 'border-accent bg-bg-2' : 'border-border'
          }`}
        >
          <span data-testid={`${p}-icon-${row.key}`} aria-hidden className="w-3 text-fg-dim">
            {view.icon}
          </span>
          <button
            type="button"
            onClick={() => select(row.nodeId)}
            className={`flex-1 truncate text-left ${view.muted ? 'text-fg/60 line-through' : 'text-fg'}`}
            title={`${view.name} · ${view.type}`}
          >
            {view.name}
          </button>
          {view.badge ? (
            <span
              data-testid={`${p}-badge-${row.key}`}
              className="shrink-0 rounded bg-bg-2 px-1 text-fg-dim"
            >
              {view.badge}
            </span>
          ) : null}
          {named === row.nodeId ? (
            <button
              type="button"
              data-testid={`${p}-goto-${row.key}`}
              className={BTN}
              title={`Edit ${view.name} on its own`}
              onClick={() => select(row.nodeId)}
            >
              go to
            </button>
          ) : null}
          {/* The edits are the selected row's toolbar, and only its: a row this stack only reaches
              by a name has none, since it is edited on its own object. */}
          {editable && active ? (
            <span data-testid={`${p}-toolbar-${row.key}`} className="flex items-center gap-1">
              {/* Drawn last-applied on top, so ▲ is LATER: one place toward the output, which is a
                  lower index in the edit's run (0 = the row the output reads, the top row). */}
              <button
                type="button"
                data-testid={`${p}-up-${row.key}`}
                className={BTN}
                disabled={steps.up === null}
                title="Move up (applied later)"
                onClick={() =>
                  steps.up !== null &&
                  run({ kind: 'move', row: row.key, to: steps.up }, 'stack: move')
                }
              >
                ▲
              </button>
              <button
                type="button"
                data-testid={`${p}-down-${row.key}`}
                className={BTN}
                disabled={steps.down === null}
                title="Move down (applied earlier)"
                onClick={() =>
                  steps.down !== null &&
                  run({ kind: 'move', row: row.key, to: steps.down }, 'stack: move')
                }
              >
                ▼
              </button>
              {/* A card that can add nothing here (#1818: a camera's Modifiers, a driver list,
                  whose drivers are bound on their param rows) shows no "+" or copy on its rows. */}
              {canAdd ? (
                <>
                  <button
                    type="button"
                    data-testid={`${p}-add-${row.key}`}
                    className={BTN}
                    title="Add after this row (applied next)"
                    onClick={() => openMenu({ above: row.key }, addAt)}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    data-testid={`${p}-duplicate-${row.key}`}
                    className={BTN}
                    title="Duplicate (the copy is applied right after this row)"
                    onClick={() => duplicate(row)}
                  >
                    ⧉
                  </button>
                </>
              ) : null}
              <button
                type="button"
                data-testid={`${p}-remove-${row.key}`}
                className={BTN}
                title="Remove"
                onClick={() => run({ kind: 'delete', row: row.key }, 'stack: delete')}
              >
                ✕
              </button>
            </span>
          ) : null}
          {editable && view.muted !== null ? (
            <button
              type="button"
              data-testid={`${p}-mute-${row.key}`}
              aria-pressed={view.muted}
              className={BTN}
              title={view.muted ? 'Show (re-enable)' : 'Hide (bypass)'}
              onClick={() => run({ kind: 'mute', row: row.key }, 'stack: mute')}
            >
              {view.muted ? '◌' : '●'}
            </button>
          ) : null}
        </div>
        {menuFor(addAt)}
        {row.template ? (
          <div className="ml-3 flex flex-col gap-0.5">
            <div className="flex items-center gap-1 text-fg-dim">
              <button
                type="button"
                data-testid={`${p}-toggle-${insideKey(row)}`}
                aria-expanded={inside}
                className="flex-1 truncate text-left hover:text-fg"
                onClick={() => toggle(insideKey(row))}
              >
                {inside ? '▾' : '▸'} inside
                {row.template.locked ? ' · locked' : ''}
                {inside ? null : ` · ${rowCount(row.template.inside)} nodes`}
              </button>
              {editable && row.template.instances > 1 ? (
                <button
                  type="button"
                  data-testid={`${p}-unique-${row.key}`}
                  className={BTN}
                  title="Give this instance its own copy of the template"
                  onClick={() => run({ kind: 'makeUnique', row: row.key }, 'stack: make unique')}
                >
                  make unique
                </button>
              ) : null}
            </div>
            {inside ? (
              <>
                <p data-testid={`${p}-template-notice-${row.key}`} className="text-warn">
                  ⚠ edits here change the template → all {row.template.instances} instance
                  {row.template.instances === 1 ? '' : 's'}
                </p>
                <div className="border-l border-border pl-1.5">
                  {renderRun(row.template.inside, named)}
                </div>
              </>
            ) : null}
          </div>
        ) : null}
        {row.groups.map((g) => renderGroup(row, g, named))}
        {editable && active && empty.length > 0 ? (
          <div className="ml-3 flex flex-wrap items-center gap-1">
            {empty.map((socket) => {
              const at = `${row.key}:${socket}:route`;
              return (
                <span key={socket} className="contents">
                  <button
                    type="button"
                    data-testid={`${p}-empty-${row.key}-${socket}`}
                    className={CHIP}
                    title={`Add something into "${socket}"`}
                    onClick={() => openMenu({ route: { owner: row.key, socket } }, at)}
                    {...dropOn({ route: { owner: row.key, socket } })}
                  >
                    + {socket}
                  </button>
                  {menuFor(at)}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  }

  /**
   * What the selected row holds that its own settings don't say, under the list: one place to read
   * it, not a line under every row. Its mix bar is here (#1894 S3): a layer's amount and mode have
   * this one home (G6), so the step's own settings no longer carry an Influence row.
   */
  function renderSettings(): ReactNode {
    if (!picked) return null;
    const { row, view } = picked;
    const mix = mixOf(state, row, ctx, uiEvaluatorCache);
    return (
      <div
        data-testid={`${p}-settings`}
        className="mt-1 flex flex-col gap-0.5 rounded border border-border px-1.5 py-1 text-fg-dim"
      >
        <p data-testid={`${p}-settings-type-${row.key}`} className="truncate text-fg">
          {view.icon} {view.name}
          <span className="text-fg-dim">
            {' '}
            {view.name !== view.type ? ` · ${view.type}` : ''}
            {view.tag ? ` · ${view.tag}` : ''}
          </span>
        </p>
        {mix ? (
          <MixBar
            key={row.key}
            mix={mix}
            p={p}
            onMix={(edit) => run({ kind: 'mix', row: row.key, ...edit }, 'set the mix')}
            onKey={() => keyMix(row.key)}
          />
        ) : null}
        {row.usedBy.length > 0 ? (
          <p data-testid={`${p}-usedby-${row.key}`} className="truncate">
            used by {row.usedBy.map((id) => nameOf(state, id)).join(', ')}
          </p>
        ) : null}
        {view.exposed.length > 0 ? (
          <p data-testid={`${p}-exposed-${row.key}`}>
            {view.exposed.map((o) => `${o.param} ${o.value}`).join(' · ')}
          </p>
        ) : null}
        {view.overridden.map((o) => (
          <p key={o.param} data-testid={`${p}-overridden-${row.key}-${o.param}`}>
            {o.param} {o.value} → overridden by input
          </p>
        ))}
      </div>
    );
  }

  /**
   * A flat run, LAST applied on top, read top to bottom (the user's decision, 2026-11-22,
   * superseding the 2026-11-09 first-on-top order). The tree already holds a run output-first — the
   * last-applied step's output is the run's result — so it is drawn in tree order, and each row
   * keeps its index in the tree's order, which is what the edits speak.
   */
  function renderRun(
    list: readonly StackRow[],
    named: string | null = null,
    shows: (row: StackRow) => boolean = () => true,
  ): ReactNode {
    // The indices of the rows drawn, in the tree's order: a move steps to the next one drawn, past
    // any row this card passes through, so the hidden rows keep their order among themselves.
    const drawn = list.flatMap((row, i) => (shows(row) ? [i] : []));
    const stepsOf = (i: number): Steps => {
      const at = drawn.indexOf(i);
      return {
        up: at > 0 ? drawn[at - 1] : null,
        down: at < drawn.length - 1 ? drawn[at + 1] : null,
      };
    };
    const applied = drawn.map((i) => ({ row: list[i], i }));
    return (
      <div className="flex flex-col gap-0.5">
        {applied.map(({ row, i }) =>
          row.kind === 'node' ? (
            renderNode(row, stepsOf(i), named)
          ) : (
            <div
              key={row.key}
              data-testid={`${p}-same-${row.key}`}
              className="flex items-center gap-1 rounded border border-dashed border-border px-1 py-0.5 text-fg-dim"
            >
              <button
                type="button"
                data-testid={`${p}-jump-${row.key}`}
                className="flex-1 truncate text-left hover:text-fg"
                title="Show the full row"
                onClick={() => jumpTo(row.nodeId)}
              >
                ⤷ {nameOf(state, row.nodeId)} = same node, shown in full elsewhere
              </button>
              {named ? null : (
                <button
                  type="button"
                  data-testid={`${p}-remove-${row.key}`}
                  className={BTN}
                  title="Stop reading it here"
                  onClick={() => run({ kind: 'delete', row: row.key }, 'stack: delete')}
                >
                  ✕
                </button>
              )}
            </div>
          ),
        )}
      </div>
    );
  }

  function renderLane(socket: string): ReactNode {
    const top = rows[0];
    if (top?.kind !== 'node') return null;
    const groups = top.groups.filter((g) => g.socket === socket);
    const at = `${top.key}:${socket}:route`;
    const shows = (row: StackRow) => {
      if (!only) return true;
      const node = state.nodes[row.nodeId];
      return node !== undefined && only(node);
    };
    const shown = groups.some((g) => g.rows.some(shows));
    // On a filtered card, "+ add" is always there, as the old stacks' was, and puts the new row
    // where the next one would go: applied last, right under the output, so it sits above the rows,
    // where the new one appears (last applied on top, 2026-11-22).
    const first = groups[0]?.rows[0];
    const lastAt = first ? `${first.key}:last` : at;
    return (
      <>
        {first && only && canAdd ? (
          <>
            <button
              type="button"
              data-testid={`${p}-add-first`}
              className={`${CHIP} self-start`}
              onClick={() => openMenu({ above: first.key }, lastAt)}
            >
              + add
            </button>
            {menuFor(lastAt)}
          </>
        ) : null}
        {groups.map((g) => (
          <div key={g.key} className="flex flex-col gap-0.5">
            {renderRun(g.rows, null, shows)}
          </div>
        ))}
        {!shown && emptyLabel ? (
          <p data-testid={`${p}-empty`} className="px-1 py-0.5 text-fg/60">
            {emptyLabel}
          </p>
        ) : null}
        {groups.length === 0 ? (
          <>
            <button
              type="button"
              data-testid={`${p}-empty-${top.key}-${socket}`}
              className={`${CHIP} self-start`}
              onClick={() => openMenu({ route: { owner: top.key, socket } }, at)}
              {...dropOn({ route: { owner: top.key, socket } })}
            >
              + add
            </button>
            {menuFor(at)}
          </>
        ) : null}
      </>
    );
  }

  return (
    <div data-testid={`${p}-panel`} className="flex flex-col gap-1 text-xs">
      {notice ? (
        <p
          data-testid={`${p}-notice`}
          role="status"
          className="rounded border border-border-strong bg-warn/10 px-1.5 py-1 text-warn"
        >
          {notice}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p data-testid={`${p}-empty`} className="px-1 py-0.5 text-fg/60">
          {(chain && emptyLabel) || 'Nothing to show.'}
        </p>
      ) : null}
      {lane ? renderLane(lane) : renderRun(rows)}
      {renderSettings()}
    </div>
  );
}

type MixEdit = Omit<Extract<StackEdit, { kind: 'mix' }>, 'kind' | 'row'>;

const MIX_INPUT =
  'w-14 rounded border border-border bg-bg-2 px-1 py-0.5 font-mono text-[10px] text-fg tabular-nums';

/**
 * The mix bar (#1894 S3): the selected layer's amount and mode, read off its declared mix
 * (`mixOf`). An amount with a holder is an animatable field (its diamond, keys, the value that
 * renders); a wrapped step with no holder yet edits a plain number, and its ◇ makes it keyable. A
 * layer with nothing to mix shows the bar dimmed and says why. Every write is a planned edit.
 */
function MixBar({
  mix,
  p,
  onMix,
  onKey,
}: {
  readonly mix: MixView;
  readonly p: string;
  readonly onMix: (edit: MixEdit) => boolean;
  readonly onKey: () => RowKeyResult;
}) {
  if (mix.kind === 'none') {
    return (
      <div
        data-testid={`${p}-mix`}
        data-mix="none"
        title={MIX_NONE_TEXT[mix.why]}
        className="flex items-center gap-1 opacity-50"
      >
        <span>Mix</span>
        <span data-testid={`${p}-mix-none`} aria-disabled="true">
          —
        </span>
      </div>
    );
  }
  // A layer's own amount is named by its param; a wrapped step's is its influence.
  const label = mix.kind === 'own' && mix.at ? mix.at.param : 'influence';
  return (
    <div data-testid={`${p}-mix`} data-mix={mix.kind} className="flex flex-col gap-0.5">
      {mix.amount === 'wired' ? (
        <p data-testid={`${p}-mix-wired`}>{label} · driven by a wire</p>
      ) : mix.at ? (
        <MixAmount at={mix.at} label={label} base={mix.amount} p={p} onMix={onMix} />
      ) : (
        <MixAmountUnheld p={p} onMix={onMix} onKey={onKey} />
      )}
      {mix.modes.length > 0 ? (
        <label className="flex items-center gap-1">
          <span className="w-16 truncate">mode</span>
          <select
            data-testid={`${p}-mix-mode`}
            value={mix.mode ?? ''}
            onChange={(e) => onMix({ mode: e.currentTarget.value })}
            className="rounded border border-border bg-bg-2 px-1 py-0.5 text-[10px] text-fg"
          >
            {mix.modes.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}

/** An amount that lives on a param: the shared animatable field, written through the plan. */
function MixAmount({
  at,
  label,
  base,
  p,
  onMix,
}: {
  readonly at: { readonly nodeId: string; readonly param: string };
  readonly label: string;
  readonly base: number;
  readonly p: string;
  readonly onMix: (edit: MixEdit) => boolean;
}) {
  const field = useAnimatableField<number>(at.nodeId, at.param, base, (amount) => {
    onMix({ amount });
  });
  const set = (raw: number) => {
    if (Number.isFinite(raw)) field.onEdit(Math.min(1, Math.max(0, raw)));
  };
  const shown = Number(field.effective.toFixed(3));
  return (
    <div className="flex items-center gap-1" {...{ [KEY_ROW_ATTR]: '' }}>
      <ParamDiamond nodeId={at.nodeId} paramPath={at.param} value={base} />
      <span className="w-14 truncate">{label}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={shown}
        disabled={field.readOnly}
        aria-label={label}
        data-testid={`${p}-mix-slider`}
        onChange={(e) => set(Number(e.currentTarget.value))}
        className="min-w-0 flex-1 accent-accent"
      />
      <input
        type="number"
        min={0}
        max={1}
        step={0.01}
        value={shown}
        readOnly={field.readOnly}
        aria-label={`${label} value`}
        data-testid={`${p}-mix-amount`}
        onChange={(e) => set(Number(e.currentTarget.value))}
        className={MIX_INPUT}
      />
    </div>
  );
}

/**
 * A wrapped step's influence before anything holds it: 1, a plain number. Setting it off 1, or ◇,
 * builds its small nodes (the planner's `mix` edit), and from then it is a `MixAmount`.
 */
function MixAmountUnheld({
  p,
  onMix,
  onKey,
}: {
  readonly p: string;
  readonly onMix: (edit: MixEdit) => boolean;
  readonly onKey: () => RowKeyResult;
}) {
  const rowKey = useRowKeyer<HTMLButtonElement>(onKey);
  return (
    <div className="flex items-center gap-1">
      <button
        ref={rowKey}
        type="button"
        {...{ [ROW_KEY_ATTR]: '' }}
        data-testid={`${p}-mix-key`}
        aria-label="Make influence keyable"
        title="Make influence keyable"
        onClick={() => onMix({ amount: 1, keyable: true })}
        className="select-none px-0.5 text-[10px] leading-none text-fg/40 hover:text-record"
      >
        ◇
      </button>
      <span className="w-14 truncate">influence</span>
      <input
        type="number"
        min={0}
        max={1}
        step={0.01}
        defaultValue={1}
        aria-label="influence value"
        data-testid={`${p}-mix-amount`}
        onChange={(e) => {
          const value = Number(e.currentTarget.value);
          if (Number.isFinite(value)) onMix({ amount: Math.min(1, Math.max(0, value)) });
        }}
        className={MIX_INPUT}
      />
    </div>
  );
}
