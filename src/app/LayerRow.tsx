// LayerRow — the one quiet layer row, drawn by both of its containers (#1927, design board 14d:
// "one row component → two containers").
//
// The shared part is what a layer IS, read off `layerView`'s `RowView`: its glyph, its name (struck
// through when muted), the badge saying only what is not its default, and its eye. Each container
// adds what only it can hold, through `children`, between the badge and the eye:
//   - the stack panel (a static list): the selected row's toolbar (▲ ▼ + ⧉ ✕) and "go to";
//   - the Anim Layers lanes (time-aware): solo and mute chips and the key dot, because there the
//     weight is keyed over time.
//
// A PURE VIEW: it edits nothing itself. Picking the row and its eye are the container's callbacks,
// so each container keeps its own road for them. The row's own drag props (the stack panel's
// reorder) pass through `rowProps`.
//
// REF: issue #1927; design board 14d (`LayerTwoContainers.dc.html`); src/app/layerView.ts (RowView);
//      src/app/StackPanel.tsx; src/timeline/AnimLayersPane.tsx.

import type { HTMLAttributes, ReactNode } from 'react';
import type { RowView } from './layerView';

/** A small bordered button, as the stack panel's toolbar draws its buttons. */
export const ROW_BTN =
  'rounded border border-border px-1.5 py-0.5 text-fg hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:hover:border-border disabled:hover:text-fg';

export interface LayerRowProps {
  /** The testid prefix: the row is `${prefix}-row-${rowKey}`, its parts `${prefix}-icon-…` etc. */
  readonly prefix: string;
  readonly rowKey: string;
  /** The node the row stands for (`data-row-key`, which scroll-to-row and I read). */
  readonly nodeId: string;
  readonly view: RowView;
  /** The selected row: drawn with the accent border. */
  readonly active: boolean;
  readonly onSelect: () => void;
  /** Toggles the row's mute, or null where it has none or the container gives no eye. */
  readonly onMute: (() => void) | null;
  /** What the container adds, drawn between the badge and the eye. */
  readonly children?: ReactNode;
  /** Passed to the row's own element: the stack panel's drag-and-drop. */
  readonly rowProps?: HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}

export function LayerRow({
  prefix,
  rowKey,
  nodeId,
  view,
  active,
  onSelect,
  onMute,
  children,
  rowProps,
}: LayerRowProps) {
  return (
    <div
      data-testid={`${prefix}-row-${rowKey}`}
      data-row-key={nodeId}
      {...rowProps}
      className={`group flex items-center gap-1 rounded border px-1 py-0.5 ${
        active ? 'border-accent bg-bg-2' : 'border-border'
      }`}
    >
      <span data-testid={`${prefix}-icon-${rowKey}`} aria-hidden className="w-3 text-fg-dim">
        {view.icon}
      </span>
      <button
        type="button"
        data-testid={`${prefix}-name-${rowKey}`}
        onClick={onSelect}
        className={`flex-1 truncate text-left ${view.muted ? 'text-fg/60 line-through' : 'text-fg'}`}
        title={`${view.name} · ${view.type}`}
      >
        {view.name}
      </button>
      {view.badge ? (
        <span
          data-testid={`${prefix}-badge-${rowKey}`}
          className="shrink-0 rounded bg-bg-2 px-1 text-fg-dim"
        >
          {view.badge}
        </span>
      ) : null}
      {children}
      {onMute && view.muted !== null ? (
        <button
          type="button"
          data-testid={`${prefix}-mute-${rowKey}`}
          aria-pressed={view.muted}
          className={ROW_BTN}
          title={view.muted ? 'Show (re-enable)' : 'Hide (bypass)'}
          onClick={onMute}
        >
          {view.muted ? '◌' : '●'}
        </button>
      ) : null}
    </div>
  );
}
