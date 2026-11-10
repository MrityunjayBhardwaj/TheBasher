// DataStackCards — the Modifiers and Material cards, drawn by the one stack panel (#1818).
//
// Geometry modifiers and material operators share one physical lane: the chain an object's `data`
// input reads, from its base data up. Each card is the stack panel on that lane, showing only its
// own operators while the other card's pass through in place, as the two old stacks filtered the
// same chain (`operatorStack.ts`, #526). Edits go through the panel's edits like every other lane.
//
// What stays here is what no tree knows: the menu's wording and order, and the banners that say
// why a card stays empty (a light has no geometry to reshape, a curve has no surface yet).
//
// REF: src/app/StackPanel.tsx; src/app/operatorStack.ts (`resolveStackBase`,
//      `resolveStackObject`); src/app/modifierGeometry.ts; issue #1818.

import { useMemo, type ReactNode } from 'react';
import { useDagStore } from '../core/dag/store';
import type { Node } from '../core/dag/types';
import { isMaterialLaneOperator, isModifierNode } from './operatorChain';
import { addableOperators, type AddableOperator } from './operatorMenu';
import { resolveStackBase, resolveStackObject } from './operatorStack';
import { canModifyGeometry, canWearMaterial, resolveDataKind } from './modifierGeometry';
import { dataSectionCapability } from './dataSectionCapability';
import { uiEvaluatorCache } from './uiEvaluatorCache';
import { SkinBindControls } from './SkinBindControls';
import { StackPanel } from './StackPanel';
import { stackOf } from './stackTree';
import type { Offer } from './stackPanelModel';

/**
 * PRESENTATION ONLY — the menu wording and the order it reads in, not membership: that comes
 * from each operator's own `section` declaration (`operatorTypesInSection`). An operator missing
 * here is still offered, under a label made from its type.
 */
const MODIFIER_LABELS: Readonly<Record<string, string>> = {
  ArrayModifier: 'Array',
  MirrorModifier: 'Mirror',
  MaskModifier: 'Mask',
  BevelModifier: 'Bevel',
  UVProjectModifier: 'UV Project',
  ArmatureModifier: 'Armature',
  CaptureModifier: 'Capture Weights',
};

/** Set before Override is the order the composition reads: set replaces, override edits it. */
const MATERIAL_LABELS: Readonly<Record<string, string>> = {
  SetMaterialOp: 'Set Material',
  MaterialOverrideOp: 'Override',
};

/**
 * The panel's offers, narrowed to one section's operators and put in its order with its words.
 * Each card names its section literally where it calls `addableOperators`: the creation-road gate
 * finds a section's "+ Add" by that literal.
 */
function sectionOffers(ordered: readonly AddableOperator[]): (offers: Offer[]) => Offer[] {
  return (offers) => {
    const possible = new Set(offers.map((o) => o.type));
    return ordered.filter((o) => possible.has(o.type));
  };
}

const isModifier = (node: Node) => isModifierNode(node);
const isMaterialOp = (node: Node) => isMaterialLaneOperator(node);

/** The data lane of the object wearing `nodeId`'s chain, or null when nothing wears it yet. */
function useDataLane(nodeId: string) {
  const base = useDagStore((s) => resolveStackBase(s.state, nodeId));
  const object = useDagStore((s) => resolveStackObject(s.state, base));
  const output = useMemo(() => (object ? { node: object, socket: 'out' } : null), [object]);
  return { base, output };
}

function Banner({
  testId,
  warn,
  children,
}: {
  testId: string;
  warn: boolean;
  children: ReactNode;
}) {
  return (
    <p
      data-testid={testId}
      className={`rounded border border-border-strong px-1.5 py-1 ${
        warn ? 'bg-warn/10 text-warn' : 'bg-bg-2 text-fg-dim'
      }`}
    >
      {children}
    </p>
  );
}

/** The Modifiers card: the geometry operators on the data lane, the top one applied last. */
export function ModifiersCard({ nodeId }: { readonly nodeId: string }) {
  const state = useDagStore((s) => s.state);
  const { base, output } = useDataLane(nodeId);
  const shape = useMemo(() => sectionOffers(addableOperators('modifier', MODIFIER_LABELS)), []);

  const canAdd = canModifyGeometry(state, base, uiEvaluatorCache);
  const dataKind = resolveDataKind(state, base, uiEvaluatorCache);
  const capability = dataKind ? dataSectionCapability(dataKind, 'modifier') : null;
  const baseType = state.nodes[base]?.type;
  // The residual banner explains modifiers already there on a source that could not be evaluated
  // (a cycle, a dangling reference); with none there, an empty card says nothing more.
  const hasModifiers = useMemo(() => {
    if (!output) return false;
    const top = stackOf(state, output)[0];
    if (top?.kind !== 'node') return false;
    return top.groups.some(
      (g) =>
        g.socket === 'data' &&
        g.rows.some((r) => {
          const node = state.nodes[r.nodeId];
          return node !== undefined && isModifier(node);
        }),
    );
  }, [state, output]);

  return (
    <div className="flex flex-col gap-1 text-xs">
      {capability?.state === 'never' ? (
        <Banner testId="modifier-not-applicable" warn={false}>
          Modifiers reshape mesh data. {baseType} has no geometry to rewrite, so this stack stays
          empty.
        </Banner>
      ) : capability?.state === 'not-yet' ? (
        <Banner testId="modifier-unsupported-source" warn>
          ⚠ Modifiers do not reshape {baseType} yet. This is a gap rather than a limit — see issue #
          {capability.issue}.
        </Banner>
      ) : hasModifiers && !canAdd ? (
        <Banner testId="modifier-unsupported-source" warn>
          ⚠ Modifiers only reshape mesh data (Box, Sphere, baked). This {baseType} source passes
          through unchanged.
        </Banner>
      ) : null}
      {output ? (
        <StackPanel
          output={output}
          lane="data"
          only={isModifier}
          shapeOffers={shape}
          emptyLabel="No modifiers."
          canAdd={canAdd}
          testIdPrefix="modifier"
        />
      ) : (
        <p className="px-1 py-0.5 text-fg/60">No object wears this geometry yet.</p>
      )}
      {/* #1353 — binding to an armature: the offer on a mesh, and what a capture did. */}
      {canAdd ? <SkinBindControls nodeId={nodeId} base={base} /> : null}
    </div>
  );
}

/** The Material card: the material operators on the same lane, the top one applied last. */
export function MaterialCard({ nodeId }: { readonly nodeId: string }) {
  const state = useDagStore((s) => s.state);
  const { base, output } = useDataLane(nodeId);
  const shape = useMemo(() => sectionOffers(addableOperators('material', MATERIAL_LABELS)), []);

  // Off the data lane (a node with no data kind) the card draws nothing, as the old one did.
  const dataKind = resolveDataKind(state, base, uiEvaluatorCache);
  if (dataKind === null) return null;
  const capability = dataSectionCapability(dataKind, 'material');

  return (
    <div className="flex flex-col gap-1 text-xs">
      {capability.state === 'not-yet' ? (
        <Banner testId="material-op-not-yet" warn>
          ⚠ {dataKind} cannot carry a material yet. This is a gap rather than a limit — see issue #
          {capability.issue}.
        </Banner>
      ) : capability.state === 'never' ? (
        <Banner testId="material-op-not-applicable" warn={false}>
          A material describes how a surface responds to light. {dataKind} has no surface, so this
          stack stays empty.
        </Banner>
      ) : null}
      {output ? (
        <StackPanel
          output={output}
          lane="data"
          only={isMaterialOp}
          shapeOffers={shape}
          emptyLabel="No material operators."
          canAdd={canWearMaterial(state, base, uiEvaluatorCache)}
          testIdPrefix="material-op"
        />
      ) : null}
    </div>
  );
}
