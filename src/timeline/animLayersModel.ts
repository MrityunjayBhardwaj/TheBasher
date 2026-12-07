// animLayersModel — what the drawer's Anim Layers tab lists, and the edits its footer runs (#1956).
//
// The tab is a CONTAINER: the selected character's pose layers as rows over time, top applied last,
// with the locked base at the bottom (design board 14d). It owns no data. The rows are read off the
// one chain walk (`poseLayerChain`) and every edit goes through a road that already exists:
//   - + Add Layer and Delete are the shared stack edit (`planStackEdit`) on the Object's `pose` lane,
//     the same edit the stack panel runs, so a layer added here is the layer the stack panel shows;
//   - Bake down is the agent's own bake verb (`mutator.animate.bakePose`) at the selected layer: it
//     and the layers under it fold into keys on a new base and are muted, never removed.
// A layer's mode, weight, solo and mute are edited by the shared param rows in the pane, not here.
//
// Pure, so it is tested without a browser.
//
// REF: issue #1956; design board 14d (`LayerTwoContainers.dc.html`); src/app/animate/poseChain.ts;
//      src/app/stackEdit.ts; src/app/animate/bakePose.ts.

import type { DagState } from '../core/dag/state';
import type { NodeRef } from '../core/dag/types';
import { getNodeType, mainInputOfType } from '../core/dag/registry';
import {
  memberEulerDegreesAt,
  memberRotationSampler,
  memberVec3At,
  playedChannels,
  poseLayerChannelOf,
  type PoseLayerChannel,
  type PoseLayerMember,
  type PoseLayerParams,
} from '../nodes/PoseLayer';
import { poseLayerChain, type PoseLayerChain } from '../app/animate/poseChain';
import { freeBakedLayerId } from '../app/animate/bakePose';
import { planStackEdit } from '../app/stackEdit';
import { freshId, nameOf } from '../app/stackPanelModel';
import { stackOf, type StackNodeRow } from '../app/stackTree';
import type { Op } from '../core/dag/types';

/** One row of the tab: a pose layer, or a Rig the wire passes through (its layers are inside it). */
export interface AnimLayerRow {
  readonly id: string;
  readonly kind: 'layer' | 'rig';
  readonly name: string;
  /** A layer's blend mode; null on a Rig. */
  readonly mode: PoseLayerParams['mode'] | null;
  readonly weight: number | null;
  readonly mute: boolean;
  readonly solo: boolean;
  /** How many keys the layer's weight curve holds; 0 when the weight is not keyed over time. */
  readonly weightKeys: number;
  /** The base layer: the character's own motion. Not moved or deleted from this tab. */
  readonly locked: boolean;
}

/** Why the tab lists nothing. */
export type AnimLayersEmpty = 'nothing-selected' | 'not-a-character';

export interface AnimLayersView {
  /** The armature Object whose layers these are, or null. */
  readonly subject: string | null;
  readonly empty: AnimLayersEmpty | null;
  /** The layers above the base, top applied last (the Object reads `rows[0]` first). */
  readonly rows: readonly AnimLayerRow[];
  /** The chain's base layer (#1211), drawn locked at the bottom; null when the chain has none. */
  readonly base: AnimLayerRow | null;
  /** What the bottom of the chain reads (the skeleton's rest pose, a clip, a retarget), by name. */
  readonly source: string | null;
  /** Whether + Add Layer would be accepted here. */
  readonly canAdd: boolean;
}

const isArmature = (state: DagState, id: string): boolean => {
  const node = state.nodes[id];
  if (node?.type !== 'Object') return false;
  const data = (node.inputs.data as { node?: string } | undefined)?.node;
  return data !== undefined && state.nodes[data]?.type === 'Skeleton';
};

/** The armature a skinned mesh Object deforms by: the Armature modifier on its data lane. */
function armatureDeforming(state: DagState, objectId: string): string | null {
  let at = (state.nodes[objectId]?.inputs.data as { node?: string } | undefined)?.node;
  const limit = Object.keys(state.nodes).length;
  for (let n = 0; at && n <= limit; n++) {
    const node = state.nodes[at];
    if (!node) return null;
    if (node.type === 'ArmatureModifier') {
      const armature = (node.inputs.armature as { node?: string } | undefined)?.node;
      return armature && isArmature(state, armature) ? armature : null;
    }
    const main = mainInputOfType(node.type);
    at = main ? (node.inputs[main] as { node?: string } | undefined)?.node : undefined;
  }
  return null;
}

/**
 * The armature Object whose layers the tab lists for a selection: the armature itself, the mesh it
 * deforms, or the Object a selected pose layer (or Rig) poses. Null for anything else.
 */
export function animLayerSubjectOf(state: DagState, selectedId: string | null): string | null {
  if (!selectedId || !state.nodes[selectedId]) return null;
  if (isArmature(state, selectedId)) return selectedId;
  const type = state.nodes[selectedId].type;
  if (type === 'Object') return armatureDeforming(state, selectedId);
  if (type !== 'PoseLayer' && type !== 'Rig') return null;
  for (const id of Object.keys(state.nodes)) {
    if (!isArmature(state, id)) continue;
    const chain = poseLayerChain(state.nodes as never, id);
    if (chain.allLayers.includes(selectedId) || chain.hops.some((h) => h.id === selectedId)) {
      return id;
    }
  }
  return null;
}

function rowOf(state: DagState, id: string, kind: 'layer' | 'rig', locked: boolean): AnimLayerRow {
  const params = (state.nodes[id]?.params ?? {}) as Partial<PoseLayerParams>;
  const layer = kind === 'layer';
  return {
    id,
    kind,
    name: nameOf(state, id),
    mode: layer ? (params.mode ?? 'override') : null,
    weight: layer ? (params.weight ?? 1) : null,
    mute: layer && params.mute === true,
    solo: layer && params.solo === true,
    weightKeys: layer
      ? (params.channels ?? [])
          .filter((c) => c.component === 'weight')
          .reduce((n, c) => n + ((c as { keyframes?: unknown[] }).keyframes?.length ?? 0), 0)
      : 0,
    locked,
  };
}

const EMPTY = (subject: string | null, empty: AnimLayersEmpty | null): AnimLayersView => ({
  subject,
  empty,
  rows: [],
  base: null,
  source: null,
  canAdd: false,
});

export function animLayersView(state: DagState, selectedId: string | null): AnimLayersView {
  if (!selectedId || !state.nodes[selectedId]) return EMPTY(null, 'nothing-selected');
  const subject = animLayerSubjectOf(state, selectedId);
  if (subject === null) return EMPTY(null, 'not-a-character');
  const chain: PoseLayerChain = poseLayerChain(state.nodes as never, subject);
  const rows = chain.hops
    .filter((h) => h.id !== chain.base)
    .map((h) => rowOf(state, h.id, h.kind, false));
  return {
    subject,
    empty: null,
    rows,
    base: chain.base ? rowOf(state, chain.base, 'layer', true) : null,
    source: chain.source ? nameOf(state, chain.source.node) : null,
    canAdd: addLayerPlan(state, subject).ok,
  };
}

/** Where along the lanes a time falls, 0..1: the one mapping the ruler, playhead and curves share. */
export function laneFraction(seconds: number, span: number): number {
  if (!(span > 0)) return 0;
  return Math.min(1, Math.max(0, seconds / span));
}

/** One point of a layer's weight as the lane draws it: a time, where it falls, the weight there. */
export interface WeightPoint {
  readonly seconds: number;
  /** `laneFraction(seconds, span)`. */
  readonly t: number;
  /** The weight the layer uses at `seconds`, in [0, 1]. */
  readonly weight: number;
}

/** A layer's weight over the lane's span (design board 14d's WEIGHT 0 → 1 track). */
export interface LayerWeightCurve {
  /** Whether the weight has keys (its curve), or is one held value. */
  readonly keyed: boolean;
  /** The line, left to right across the span: samples of the curve, or the held value's ends. */
  readonly points: readonly WeightPoint[];
  /** The keys that fall inside the span, each at the weight the layer uses there. */
  readonly keys: readonly WeightPoint[];
}

/** How many even steps a keyed weight is sampled at across the span (the keys are added to them). */
export const WEIGHT_CURVE_STEPS = 120;

/**
 * #1927 — the weight a pose layer uses at `seconds`, read by the layer's OWN declared sampler
 * (`PoseLayer.ownKeys.weight.valueAt`): the keyed curve unless muted, else the static weight,
 * clamped to [0, 1] as the fold clamps it. Read == render: nothing here interpolates a key.
 */
export function layerWeightAt(params: unknown, seconds: number): number {
  const own = getNodeType('PoseLayer')?.ownKeys?.weight;
  if (!own) return 1;
  return own.valueAt(params, seconds) as number;
}

/**
 * #1927 — a pose layer's weight across the lane's span `[0, span]`, for the lane to draw: sampled
 * at even steps and at every key inside the span (and just before each, so a held step stands
 * upright), each sample read by `layerWeightAt`. A weight with no keys is one held value, drawn
 * flat. Pure, so the curve a lane draws is the curve the tests read.
 */
export function layerWeightCurve(
  params: unknown,
  span: number,
  steps: number = WEIGHT_CURVE_STEPS,
): LayerWeightCurve {
  const own = getNodeType('PoseLayer')?.ownKeys?.weight;
  const keyTimes = (own?.keysOf(params) ?? []).map((k) => k.time);
  const end = span > 0 ? span : 0;
  const at = (seconds: number): WeightPoint => ({
    seconds,
    t: laneFraction(seconds, end),
    weight: layerWeightAt(params, seconds),
  });
  if (keyTimes.length === 0) {
    return { keyed: false, points: [at(0), at(end)], keys: [] };
  }
  const inside = keyTimes.filter((s) => s >= 0 && s <= end);
  const before = end * 1e-6;
  const times = new Set<number>();
  const n = Math.max(1, Math.floor(steps));
  for (let i = 0; i <= n; i++) times.add((end * i) / n);
  for (const s of inside) {
    times.add(s);
    if (s - before > 0) times.add(s - before);
  }
  const points = [...times].sort((a, b) => a - b).map(at);
  const keys = [...new Set(inside)].sort((a, b) => a - b).map(at);
  return { keyed: true, points, keys };
}

/** The rows whose name holds `text` (case ignored); blank text keeps them all. */
export function filterLayerRows(rows: readonly AnimLayerRow[], text: string): AnimLayerRow[] {
  const needle = text.trim().toLowerCase();
  return needle === '' ? [...rows] : rows.filter((r) => r.name.toLowerCase().includes(needle));
}

const outputOf = (subject: string): NodeRef => ({ node: subject, socket: 'out' });

/** The Object's row in the stack tree, and the full rows of its `pose` lane, output-first. */
function poseLane(state: DagState, subject: string) {
  const top = stackOf(state, outputOf(subject))[0];
  if (top?.kind !== 'node') return null;
  const group = top.groups.find((g) => g.socket === 'pose');
  return { top, rows: group?.rows ?? [] };
}

/**
 * #1927 — the pose lane's stack rows by node id: what the shared layer row (`LayerRow`) reads each
 * layer through (`layerView`), the same rows the stack panel draws for that lane.
 */
export function poseStackRows(state: DagState, subject: string): ReadonlyMap<string, StackNodeRow> {
  const rows = new Map<string, StackNodeRow>();
  for (const row of poseLane(state, subject)?.rows ?? []) {
    if (row.kind === 'node') rows.set(row.nodeId, row);
  }
  return rows;
}

export type AnimLayerPlan =
  | { readonly ok: true; readonly ops: Op[]; readonly nodeId: string }
  | { readonly ok: false; readonly reason: string };

/**
 * + Add Layer: a new pose layer on top of the chain (applied last), through the shared stack edit.
 * The layer starts as the stack edit leaves it: override, weight 1, no bones, so nothing moves.
 */
export function addLayerPlan(state: DagState, subject: string): AnimLayerPlan {
  if (!isArmature(state, subject)) {
    return { ok: false, reason: 'Pose layers sit on a character’s armature.' };
  }
  const lane = poseLane(state, subject);
  if (!lane) return { ok: false, reason: 'This character has no pose lane.' };
  const first = lane.rows[0];
  const nodeId = freshId(state, 'PoseLayer');
  const plan = planStackEdit(state, outputOf(subject), {
    kind: 'add',
    nodeId,
    nodeType: 'PoseLayer',
    place: first ? { above: first.key } : { route: { owner: lane.top.key, socket: 'pose' } },
  });
  return plan.ok ? { ok: true, ops: plan.ops, nodeId } : { ok: false, reason: plan.reason };
}

/** Delete: the layer goes, and the wire joins back up around it, through the shared stack edit. */
export function deleteLayerPlan(state: DagState, subject: string, layerId: string): AnimLayerPlan {
  const chain = poseLayerChain(state.nodes as never, subject);
  if (layerId === chain.base) {
    return { ok: false, reason: 'The base is the character’s own motion; a bind replaces it.' };
  }
  const lane = poseLane(state, subject);
  const row = lane?.rows.find((r): r is StackNodeRow => r.kind === 'node' && r.nodeId === layerId);
  if (!row || !chain.hops.some((h) => h.id === layerId)) {
    return { ok: false, reason: 'That is not a layer of this character.' };
  }
  const plan = planStackEdit(state, outputOf(subject), { kind: 'delete', row: row.key });
  return plan.ok
    ? { ok: true, ops: plan.ops, nodeId: layerId }
    : { ok: false, reason: plan.reason };
}

/** Where a layer moves to, as the NLA editor's Track → Move names them (#1927). */
export type LayerMove = 'up' | 'down' | 'top' | 'bottom';

/**
 * #1927 — reorder a layer, as Blender's NLA editor does in its own track list (Track → Move, PageUp
 * / PageDown, with Shift to the top / bottom). The pose lane's one owner of order is this tab, as the
 * stack panel is for the static lanes, and the edit is the planner's one `move`: the same edit, one
 * undo step, the same refusals. Up is later (toward the top, applied last). A layer never goes
 * under the locked base: the base is the character's own motion, read off the rest pose, and a
 * layer below it would be what the base overrides.
 */
export function moveLayerPlan(
  state: DagState,
  subject: string,
  layerId: string,
  where: LayerMove,
): AnimLayerPlan {
  const chain = poseLayerChain(state.nodes as never, subject);
  if (layerId === chain.base) {
    return { ok: false, reason: 'The base stays at the bottom; a bind replaces it.' };
  }
  const run = (poseLane(state, subject)?.rows ?? []).filter(
    (r): r is StackNodeRow => r.kind === 'node',
  );
  const at = run.findIndex((r) => r.nodeId === layerId);
  if (at < 0) return { ok: false, reason: 'That is not a layer of this character.' };
  const baseAt = run.findIndex((r) => r.nodeId === chain.base);
  const lowest = (baseAt < 0 ? run.length : baseAt) - 1;
  const to = where === 'up' ? at - 1 : where === 'down' ? at + 1 : where === 'top' ? 0 : lowest;
  const upward = where === 'up' || where === 'top';
  if (to < 0 || to > lowest || to === at) {
    return {
      ok: false,
      reason: upward
        ? 'It is already on top: applied last.'
        : 'It is already the lowest layer above the base.',
    };
  }
  const plan = planStackEdit(state, outputOf(subject), { kind: 'move', row: run[at].key, to });
  return plan.ok
    ? { ok: true, ops: plan.ops, nodeId: layerId }
    : { ok: false, reason: plan.reason };
}

/** The bake verb's spec for Bake down at `layerId`, or null where there is nothing to bake down. */
export function bakeDownArgs(
  state: DagState,
  subject: string,
  layerId: string,
): {
  object: string;
  at: string;
  poses: 'every';
  interpolation: 'linear';
  layerId: string;
} | null {
  const chain = poseLayerChain(state.nodes as never, subject);
  if (layerId === chain.base || !chain.layers.includes(layerId)) return null;
  return {
    object: subject,
    at: layerId,
    poses: 'every',
    interpolation: 'linear',
    layerId: freeBakedLayerId(state, subject),
  };
}

/** The layer-state fields the footer toggles. */
export type LayerToggle = 'mute' | 'solo';

/**
 * Mute / Solo from the footer: the spec of the agent's own layer-state verb
 * (`mutator.pose.setPoseLayerState`, #1927), flipping one field of the picked layer, so the tab
 * and the agent change a layer's state by one road (UI == agent). Null where the row has no such
 * state to flip here: a Rig, or the locked base (the character's own motion).
 */
export function layerToggleArgs(
  row: AnimLayerRow,
  field: LayerToggle,
): { layerId: string; mute?: boolean; solo?: boolean } | null {
  if (row.kind !== 'layer' || row.locked) return null;
  return field === 'mute'
    ? { layerId: row.id, mute: !row.mute }
    : { layerId: row.id, solo: !row.solo };
}

/** One of a bone's three parts, as the selected layer gives it at the playhead (#1927). */
export interface LayerBoneCell {
  /** What the cell reads: the value, compact, or `—` where the layer leaves the part alone. */
  readonly text: string;
  /** Whether the layer gives this part a value at all (false: `—`, the part passes through). */
  readonly set: boolean;
  /** Whether that value is read off a played key curve (a muted curve is not played). */
  readonly keyed: boolean;
  /** The full value, for a tooltip. */
  readonly title: string;
}

/** One member of the selected layer: its bone and what the layer gives each part of it now. */
export interface LayerBoneRow {
  readonly bone: string;
  /** The member's rotation mode: an euler order, or quaternion. */
  readonly rotationMode: PoseLayerMember['rotationMode'];
  readonly position: LayerBoneCell;
  readonly rotation: LayerBoneCell;
  readonly scale: LayerBoneCell;
}

/**
 * The selected layer's bones: its members, one row each, or (for an `ik` layer, which holds no
 * members) a plain line saying what it does instead.
 */
export type LayerBonesView =
  | { readonly kind: 'members'; readonly rows: readonly LayerBoneRow[] }
  | { readonly kind: 'ik'; readonly note: string };

const AXES = ['X', 'Y', 'Z'] as const;
/** A number as shown: fixed places, trailing zeros kept only when asked, never `-0`. */
const num = (v: number, places: number): string => {
  const text = v.toFixed(places);
  return Number(text) === 0 ? (0).toFixed(places) : text;
};
const deg = (v: number): string => {
  const text = num(v, 1);
  return text.endsWith('.0') ? text.slice(0, -2) : text;
};

const UNSET: LayerBoneCell = {
  text: '—',
  set: false,
  keyed: false,
  title: 'Not held by this layer: what arrives from below passes through.',
};

function cell(text: string, keyed: boolean, title: string): LayerBoneCell {
  return { text, set: true, keyed, title: `${title} (${keyed ? 'keyed' : 'static'})` };
}

/** The axes whose shown value is not `zero`, lettered; every axis at `zero` reads as `zero`. */
function axesText(v: readonly number[], shown: (n: number) => string, zero: string): string {
  const parts = AXES.flatMap((a, i) => (shown(v[i]) === zero ? [] : [`${a} ${shown(v[i])}`]));
  return parts.length === 0 ? zero : parts.join(' ');
}

/**
 * #1927 — whether what `layerBoneRows` shows can change with time: a member's played (unmuted) key
 * curve. The weight's curve does not count: it is not a bone's value. An ik layer lists no values.
 */
export function layerBonesMove(
  params: Pick<PoseLayerParams, 'mode' | 'members' | 'channels'>,
): boolean {
  if (params.mode === 'ik') return false;
  const bones = new Set(params.members.map((m) => m.bone));
  return playedChannels(params.channels).some((c) => c.component !== 'weight' && bones.has(c.bone));
}

/**
 * #1927 — the bones the selected layer holds and what it gives each one at `seconds` (design board
 * 14d: "members & per-bone values live here — not in the row"). READ == RENDER: every value is read
 * by the readers the layer's own evaluate reads its members through (`memberVec3At`,
 * `memberEulerDegreesAt`, `memberRotationSampler` over the curves it plays), so a muted curve shows
 * the member's static value, or `—`, exactly as it plays. The values are the layer's own, before its
 * mode and weight fold them onto what arrives. A curve for a bone that is no member plays nothing,
 * so it is not listed.
 */
export function layerBoneRows(
  params: Pick<PoseLayerParams, 'mode' | 'members' | 'channels' | 'ik'>,
  seconds: number,
): LayerBonesView {
  if (params.mode === 'ik') {
    const ik = params.ik;
    return {
      kind: 'ik',
      note: ik
        ? `An IK layer holds no bones: it solves ${ik.root} → ${ik.mid} → ${ik.tip} toward ${ik.goal}` +
          `${ik.pole ? `, bending toward ${ik.pole}` : ''}, and its weight blends the solve over what arrives.`
        : 'An IK layer holds no bones, and no chain is set yet: it passes the pose through.',
    };
  }
  const played = playedChannels(params.channels);
  const keyed = (bone: string, component: PoseLayerChannel['component']) =>
    poseLayerChannelOf(played, bone, component) !== undefined;
  const rows = params.members.map((member): LayerBoneRow => {
    const position = memberVec3At(member, params.channels, 'position', seconds);
    const scale = memberVec3At(member, params.channels, 'scale', seconds);
    let rotation: LayerBoneCell = UNSET;
    if (member.rotationMode === 'quaternion') {
      const q = memberRotationSampler(member, played)?.(seconds) ?? null;
      if (q) {
        const [x, y, z, w] = q;
        const parts = [w, x, y, z].map((n) => num(n, 2));
        rotation = cell(
          `q ${parts.join(' ')}`,
          keyed(member.bone, 'quaternion'),
          `Quaternion w ${num(w, 4)} x ${num(x, 4)} y ${num(y, 4)} z ${num(z, 4)}`,
        );
      }
    } else {
      const e = memberEulerDegreesAt(member, params.channels, seconds);
      if (e) {
        rotation = cell(
          `${axesText(e, deg, '0')}°`,
          keyed(member.bone, 'rotation'),
          `Euler ${member.rotationMode}: ${AXES.map((a, i) => `${a} ${num(e[i], 2)}°`).join(' ')}`,
        );
      }
    }
    const uniform =
      scale && num(scale[0], 2) === num(scale[1], 2) && num(scale[1], 2) === num(scale[2], 2);
    return {
      bone: member.bone,
      rotationMode: member.rotationMode,
      position: position
        ? cell(
            axesText(position, (n) => num(n, 2), '0.00'),
            keyed(member.bone, 'position'),
            `Position ${AXES.map((a, i) => `${a} ${num(position[i], 4)}`).join(' ')}`,
          )
        : UNSET,
      rotation,
      scale: scale
        ? cell(
            uniform
              ? `×${num(scale[0], 2)}`
              : AXES.map((a, i) => `${a} ${num(scale[i], 2)}`).join(' '),
            keyed(member.bone, 'scale'),
            `Scale ${AXES.map((a, i) => `${a} ${num(scale[i], 4)}`).join(' ')}`,
          )
        : UNSET,
    };
  });
  return { kind: 'members', rows };
}
