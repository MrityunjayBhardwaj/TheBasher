// #1956 — what the drawer's Anim Layers tab lists, and the three edits its footer runs.
//
// The native skinned bar (Blender's own export) imports as an armature Object whose pose reads a
// base layer holding the file's keys, on the skeleton's rest pose (#1211). Every case reads the
// real import, and every edit goes through the shared stack edit or the agent's bake verb.

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, applyOp } from '../core/dag';
import type { DagState } from '../core/dag/state';
import type { Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { buildNativeGltfImportOps } from '../core/import/nativeGltfImport';
import { registerAllNodes } from '../nodes/registerAll';
import { poseLayerChain } from '../app/animate/poseChain';
import {
  addLayerPlan,
  animLayerSubjectOf,
  animLayersView,
  bakeDownArgs,
  deleteLayerPlan,
  filterLayerRows,
  laneFraction,
  layerToggleArgs,
  layerWeightAt,
  layerWeightCurve,
  moveLayerPlan,
  type AnimLayerRow,
} from './animLayersModel';
import { getMutator, registerAllMutators } from '../agent/mutators';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

interface Bar {
  readonly state: DagState;
  readonly armature: string;
  readonly mesh: string;
  readonly base: string;
}

async function bar(): Promise<Bar> {
  let state = buildDefaultDagState();
  const bytes = readFileSync('public/assets/skinned-bar.glb');
  const result = await buildNativeGltfImportOps({
    buffer: bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
    assetRef: 'user-imports/native/skinned-bar.glb',
    sceneNodeId: state.outputs.scene!.node,
    storeImage: async () => 'img',
  });
  if ('refused' in result) throw new Error(result.refused);
  for (const op of result.ops) state = applyOp(state, op).next;
  const modifier = Object.values(state.nodes).find((n) => n.type === 'ArmatureModifier')!;
  const armature = (modifier.inputs.armature as { node: string }).node;
  const mesh = Object.values(state.nodes).find(
    (n) => n.type === 'Object' && n.id !== armature && reaches(state, n.id, modifier.id),
  )!.id;
  const base = poseLayerChain(state.nodes as never, armature).base!;
  return { state, armature, mesh, base };
}

/** Whether `objectId`'s data lane passes through `nodeId`. */
function reaches(state: DagState, objectId: string, nodeId: string): boolean {
  let at = (state.nodes[objectId].inputs.data as { node?: string } | undefined)?.node;
  for (let n = 0; at && n < 32; n++) {
    if (at === nodeId) return true;
    const next = state.nodes[at]?.inputs;
    at =
      (next?.in as { node?: string } | undefined)?.node ?? (next?.data as { node?: string })?.node;
  }
  return false;
}

function apply(state: DagState, ops: readonly Op[]): DagState {
  let next = state;
  for (const op of ops) next = applyOp(next, op).next;
  return next;
}

function added(state: DagState, subject: string): { state: DagState; id: string } {
  const plan = addLayerPlan(state, subject);
  if (!plan.ok) throw new Error(plan.reason);
  return { state: apply(state, plan.ops), id: plan.nodeId };
}

describe('animLayerSubjectOf — whose layers the tab lists', () => {
  it('is null with nothing selected', () => {
    expect(animLayerSubjectOf(buildDefaultDagState(), null)).toBeNull();
  });

  it('is the armature itself, its skinned mesh, or the Object a selected layer poses', async () => {
    const { state, armature, mesh, base } = await bar();
    expect(animLayerSubjectOf(state, armature)).toBe(armature);
    expect(animLayerSubjectOf(state, mesh)).toBe(armature);
    expect(animLayerSubjectOf(state, base)).toBe(armature);
  });

  it('is null for an object that is no character (the default cube)', () => {
    const state = buildDefaultDagState();
    const cube = Object.values(state.nodes).find((n) => n.type === 'Object')!.id;
    expect(animLayerSubjectOf(state, cube)).toBeNull();
  });
});

describe('animLayersView — the rows, top applied last', () => {
  it('says why it lists nothing: no selection, or not a character', () => {
    const state = buildDefaultDagState();
    expect(animLayersView(state, null).empty).toBe('nothing-selected');
    const cube = Object.values(state.nodes).find((n) => n.type === 'Object')!.id;
    expect(animLayersView(state, cube).empty).toBe('not-a-character');
  });

  it('a fresh import holds no layer rows, and its base layer is the locked bottom row', async () => {
    const { state, armature, base } = await bar();
    const view = animLayersView(state, armature);
    expect(view.empty).toBeNull();
    expect(view.subject).toBe(armature);
    expect(view.rows).toEqual([]);
    expect(view.base?.id).toBe(base);
    expect(view.base?.locked).toBe(true);
    expect(view.canAdd).toBe(true);
  });

  it('lists layers top applied last: a layer added later sits above one added earlier', async () => {
    const { state: s0, armature, base } = await bar();
    const first = added(s0, armature);
    const second = added(first.state, armature);
    const view = animLayersView(second.state, armature);
    expect(view.rows.map((r) => r.id)).toEqual([second.id, first.id]);
    // The base stays at the bottom, apart from the rows.
    expect(view.base?.id).toBe(base);
    // And that is the order the wire applies them in: the Object reads the newest first.
    expect(poseLayerChain(second.state.nodes as never, armature).layers).toEqual([
      second.id,
      first.id,
      base,
    ]);
  });

  it('reads each layer as it is: mode, weight, mute, solo and how many weight keys it holds', async () => {
    const { state: s0, armature } = await bar();
    const { state: s1, id } = added(s0, armature);
    const s2 = apply(s1, [
      { type: 'setParam', nodeId: id, paramPath: 'mode', value: 'additive' },
      { type: 'setParam', nodeId: id, paramPath: 'weight', value: 0.5 },
      { type: 'setParam', nodeId: id, paramPath: 'mute', value: true },
      { type: 'setParam', nodeId: id, paramPath: 'solo', value: true },
      {
        type: 'setParam',
        nodeId: id,
        paramPath: 'channels',
        value: [
          {
            bone: '',
            component: 'weight',
            keyframes: [
              { time: 0, value: 0 },
              { time: 1, value: 1 },
            ],
          },
        ],
      },
    ] as Op[]);
    const [row] = animLayersView(s2, armature).rows;
    expect(row).toMatchObject({
      id,
      kind: 'layer',
      mode: 'additive',
      weight: 0.5,
      mute: true,
      solo: true,
      weightKeys: 2,
      locked: false,
    });
  });
});

describe('the footer edits', () => {
  it('Add is refused, with a reason, where there is no character', () => {
    const state = buildDefaultDagState();
    const cube = Object.values(state.nodes).find((n) => n.type === 'Object')!.id;
    expect(animLayersView(state, cube).canAdd).toBe(false);
    expect(addLayerPlan(state, cube).ok).toBe(false);
  });

  it('Add works on a character whose pose is unwired, or wired straight to the skeleton', async () => {
    const { state, armature } = await bar();
    const feed = state.nodes[armature].inputs.pose as { node: string; socket: string };
    const bare = apply(state, [
      { type: 'disconnect', from: feed, to: { node: armature, socket: 'pose' } },
    ] as Op[]);
    const one = added(bare, armature);
    expect(poseLayerChain(one.state.nodes as never, armature).layers).toEqual([one.id]);
    const skeleton = (state.nodes[armature].inputs.data as { node: string }).node;
    const direct = apply(bare, [
      {
        type: 'connect',
        from: { node: skeleton, socket: 'pose' },
        to: { node: armature, socket: 'pose' },
      },
    ] as Op[]);
    const two = added(direct, armature);
    const chain = poseLayerChain(two.state.nodes as never, armature);
    expect(chain.layers).toEqual([two.id]);
    expect(chain.source).toEqual({ node: skeleton, socket: 'pose' });
  });

  it('Delete takes a layer out and joins the wire back up', async () => {
    const { state: s0, armature, base } = await bar();
    const a = added(s0, armature);
    const b = added(a.state, armature);
    const plan = deleteLayerPlan(b.state, armature, a.id);
    if (!plan.ok) throw new Error(plan.reason);
    const after = apply(b.state, plan.ops);
    expect(after.nodes[a.id]).toBeUndefined();
    expect(poseLayerChain(after.nodes as never, armature).layers).toEqual([b.id, base]);
  });

  it('Delete is refused on the locked base, and on a node that is no layer of the subject', async () => {
    const { state, armature, base } = await bar();
    expect(deleteLayerPlan(state, armature, base).ok).toBe(false);
    expect(deleteLayerPlan(state, armature, 'nope').ok).toBe(false);
  });

  it('Bake down bakes at the selected layer into a free layer id, never at the base', async () => {
    const { state: s0, armature, base } = await bar();
    const { state, id } = added(s0, armature);
    const args = bakeDownArgs(state, armature, id);
    expect(args).toMatchObject({ object: armature, at: id, poses: 'every' });
    expect(typeof args?.layerId).toBe('string');
    expect(state.nodes[args!.layerId]).toBeUndefined();
    expect(bakeDownArgs(state, armature, base)).toBeNull();
  });
});

describe('filterLayerRows', () => {
  it('keeps rows whose name holds the text, case ignored; empty text keeps all', async () => {
    const { state: s0, armature } = await bar();
    const a = added(s0, armature);
    const b = added(a.state, armature);
    const named = apply(b.state, [
      { type: 'setParam', nodeId: a.id, paramPath: 'name', value: 'Head turn' },
      { type: 'setParam', nodeId: b.id, paramPath: 'name', value: 'Foot tweak' },
    ] as Op[]);
    const rows = animLayersView(named, armature).rows;
    expect(filterLayerRows(rows, '').map((r) => r.id)).toEqual([b.id, a.id]);
    expect(filterLayerRows(rows, 'HEAD').map((r) => r.id)).toEqual([a.id]);
    expect(filterLayerRows(rows, '  ').map((r) => r.id)).toEqual([b.id, a.id]);
  });
});

describe('layerToggleArgs (#1927 — the footer speaks the agent’s layer-state verb)', () => {
  const row = (over: Partial<AnimLayerRow>): AnimLayerRow => ({
    id: 'L1',
    kind: 'layer',
    name: 'Layer 1',
    mode: 'override',
    weight: 1,
    mute: false,
    solo: false,
    weightKeys: 0,
    locked: false,
    ...over,
  });

  it('flips the one field asked, on the picked layer', () => {
    expect(layerToggleArgs(row({}), 'mute')).toEqual({ layerId: 'L1', mute: true });
    expect(layerToggleArgs(row({ mute: true }), 'mute')).toEqual({ layerId: 'L1', mute: false });
    expect(layerToggleArgs(row({}), 'solo')).toEqual({ layerId: 'L1', solo: true });
    expect(layerToggleArgs(row({ solo: true }), 'solo')).toEqual({ layerId: 'L1', solo: false });
  });

  it('refuses the locked base and a Rig', () => {
    expect(layerToggleArgs(row({ locked: true }), 'mute')).toBeNull();
    expect(layerToggleArgs(row({ kind: 'rig', mode: null, weight: null }), 'solo')).toBeNull();
  });

  it('its spec is one the registered verb accepts, and builds the one setParam it names', () => {
    registerAllMutators();
    const m = getMutator('mutator.pose.setPoseLayerState');
    expect(m, 'the layer-state verb is registered').toBeDefined();
    const spec = layerToggleArgs(row({}), 'solo')!;
    const parsed = m!.spec.safeParse(spec);
    expect(parsed.success).toBe(true);
    expect(m!.build(parsed.data as never, {} as never, {} as never)).toEqual([
      { type: 'setParam', nodeId: 'L1', paramPath: 'solo', value: true },
    ]);
  });
});

// #1927 — order is edited in the tab, as Blender's NLA editor orders its own tracks (Track → Move):
// up / down one place, to the top / bottom, never under the locked base.
describe('moveLayerPlan — the tab reorders layers', () => {
  async function three() {
    const { state: s0, armature, base } = await bar();
    const a = added(s0, armature);
    const b = added(a.state, armature);
    const c = added(b.state, armature);
    // Top applied last: c (newest) on top, then b, then a, then the base.
    expect(poseLayerChain(c.state.nodes as never, armature).layers).toEqual([
      c.id,
      b.id,
      a.id,
      base,
    ]);
    return { state: c.state, armature, base, a: a.id, b: b.id, c: c.id };
  }
  const moved = (
    state: DagState,
    armature: string,
    id: string,
    where: 'up' | 'down' | 'top' | 'bottom',
  ) => {
    const plan = moveLayerPlan(state, armature, id, where);
    if (!plan.ok) throw new Error(plan.reason);
    return apply(state, plan.ops);
  };
  const order = (state: DagState, armature: string) =>
    poseLayerChain(state.nodes as never, armature).layers;

  it('up and down move one place; top and bottom go to the ends above the base', async () => {
    const { state, armature, base, a, b, c } = await three();
    expect(order(moved(state, armature, a, 'up'), armature)).toEqual([c, a, b, base]);
    expect(order(moved(state, armature, c, 'down'), armature)).toEqual([b, c, a, base]);
    expect(order(moved(state, armature, a, 'top'), armature)).toEqual([a, c, b, base]);
    expect(order(moved(state, armature, c, 'bottom'), armature)).toEqual([b, a, c, base]);
  });

  it('refuses past either end, the base itself, and a node that is no layer here, saying why', async () => {
    const { state, armature, base, a, c } = await three();
    expect(moveLayerPlan(state, armature, c, 'up')).toMatchObject({ ok: false, reason: /on top/ });
    expect(moveLayerPlan(state, armature, c, 'top')).toMatchObject({ ok: false });
    // The lowest layer stays above the base: a layer under it would be what the base overrides.
    expect(moveLayerPlan(state, armature, a, 'down')).toMatchObject({
      ok: false,
      reason: /lowest layer above the base/,
    });
    expect(moveLayerPlan(state, armature, a, 'bottom')).toMatchObject({ ok: false });
    expect(moveLayerPlan(state, armature, base, 'up')).toMatchObject({ ok: false });
    expect(moveLayerPlan(state, armature, 'nope', 'up')).toMatchObject({ ok: false });
  });
});

// #1927 — the lane draws the layer's weight over the span (board 14d). Every point is read by the
// layer's own sampler (`PoseLayer.ownKeys.weight.valueAt`), so the lane draws what the fold uses.
describe('layerWeightCurve — a layer’s weight across the lane', () => {
  const weightKeys = (keyframes: readonly Record<string, unknown>[]) => ({
    weight: 0.5,
    channels: [{ bone: '', component: 'weight', keyframes }],
  });

  it('a weight with no keys is one held line at the static weight, across the whole span', () => {
    const curve = layerWeightCurve({ weight: 0.5, channels: [] }, 10);
    expect(curve.keyed).toBe(false);
    expect(curve.keys).toEqual([]);
    expect(curve.points.map((p) => [p.t, p.weight])).toEqual([
      [0, 0.5],
      [1, 0.5],
    ]);
  });

  it('a keyed weight follows its easing, not a straight line from key to key', () => {
    // A cubic segment eases: halfway in time is not halfway in weight. The engine reads a
    // segment's easing off the key it arrives at, so a reader that guessed would draw it wrong.
    const params = weightKeys([
      { time: 2, value: 0 },
      { time: 6, value: 1, easing: 'cubic' },
    ]);
    const curve = layerWeightCurve(params, 8, 16);
    expect(curve.keyed).toBe(true);
    const linear = (s: number) => Math.min(1, Math.max(0, (s - 2) / 4));
    const inSegment = curve.points.filter((p) => p.seconds > 2 && p.seconds < 6);
    expect(inSegment.length).toBeGreaterThan(4);
    expect(
      Math.max(...inSegment.map((p) => Math.abs(p.weight - linear(p.seconds)))),
    ).toBeGreaterThan(0.05);
    // Each point is the weight the layer uses there, at the lane's own x.
    for (const p of curve.points) {
      expect(p.weight).toBeCloseTo(layerWeightAt(params, p.seconds), 12);
      expect(p.t).toBe(laneFraction(p.seconds, 8));
    }
    // Held before the first key and after the last, as the channel extends.
    expect(curve.points[0].weight).toBe(0);
    expect(curve.points[curve.points.length - 1].weight).toBe(1);
  });

  it('draws the keys as points at their times, and samples exactly at each key', () => {
    const params = weightKeys([
      { time: 1, value: 0.2 },
      { time: 3, value: 0.8 },
      { time: 12, value: 0.4 }, // past the span: drawn by the line's hold, not as a dot
    ]);
    const curve = layerWeightCurve(params, 10, 4);
    expect(curve.keys.map((k) => [k.seconds, k.t])).toEqual([
      [1, 0.1],
      [3, 0.3],
    ]);
    expect(curve.keys[0].weight).toBeCloseTo(0.2, 12);
    expect(curve.keys[1].weight).toBeCloseTo(0.8, 12);
    const times = curve.points.map((p) => p.seconds);
    expect(times).toContain(1);
    expect(times).toContain(3);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(times[0]).toBe(0);
    expect(times[times.length - 1]).toBe(10);
  });

  it('a keyed weight outside [0, 1] draws clamped, as the fold clamps it', () => {
    const params = weightKeys([
      { time: 0, value: -0.5 },
      { time: 2, value: 1.5 },
    ]);
    const curve = layerWeightCurve(params, 4, 8);
    for (const p of curve.points) {
      expect(p.weight).toBeGreaterThanOrEqual(0);
      expect(p.weight).toBeLessThanOrEqual(1);
    }
    expect(curve.keys.map((k) => k.weight)).toEqual([0, 1]);
    expect(curve.points.find((p) => p.seconds === 1)!.weight).toBeCloseTo(0.5, 12);
    expect(curve.points.filter((p) => p.weight === 0).length).toBeGreaterThan(1);
  });

  it('reads a real layer’s params, keyed through the stack road', async () => {
    const { state: s0, armature } = await bar();
    const { state: s1, id } = added(s0, armature);
    const s2 = apply(s1, [
      {
        type: 'setParam',
        nodeId: id,
        paramPath: 'channels',
        value: [
          {
            bone: '',
            component: 'weight',
            keyframes: [
              { time: 0, value: 0 },
              { time: 1, value: 1 },
            ],
          },
        ],
      },
    ] as Op[]);
    const curve = layerWeightCurve(s2.nodes[id].params, 2, 4);
    expect(curve.keyed).toBe(true);
    expect(curve.keys.map((k) => [k.seconds, k.weight])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(layerWeightAt(s2.nodes[id].params, 0.5)).toBeCloseTo(0.5, 12);
  });
});
