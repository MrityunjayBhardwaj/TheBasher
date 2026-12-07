// #1927 — the agent authors a character's pose-layer stack by the Anim Layers tab's own roads.
//
// Every case reads the real import of the native skinned bar (an armature Object whose pose reads a
// base layer holding the file's keys, #1211). UI == agent: for the same graph and the same edit, the
// agent's plan is the tab's plan, op for op, and a refusal is the tab's refusal, word for word.

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, applyOp } from '../../../core/dag';
import type { DagState } from '../../../core/dag/state';
import type { Op } from '../../../core/dag/types';
import { buildDefaultDagState } from '../../../core/project/default';
import { buildNativeGltfImportOps } from '../../../core/import/nativeGltfImport';
import { registerAllNodes } from '../../../nodes/registerAll';
import { getNodeType } from '../../../core/dag/registry';
import { poseLayerChain } from '../../../app/animate/poseChain';
import {
  addLayerPlan,
  animLayersView,
  deleteLayerPlan,
  moveLayerPlan,
  type AnimLayerPlan,
  type LayerMove,
} from '../../../timeline/animLayersModel';
import { __resetMutatorRegistryForTests, getMutator, registerAllMutators, validatePlan } from '..';
import { editPoseLayerStackMutator } from './editPoseLayerStack';
import { setPoseLayerStateMutator } from './setPoseLayerState';
import { proposePlanTool } from '../tool';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
  __resetMutatorRegistryForTests();
  registerAllMutators();
});

async function bar(): Promise<{ state: DagState; armature: string; base: string }> {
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
  const base = poseLayerChain(state.nodes as never, armature).base!;
  return { state, armature, base };
}

function apply(state: DagState, ops: readonly Op[]): DagState {
  let next = state;
  for (const op of ops) next = applyOp(next, op).next;
  return next;
}

/** The agent's plan for `edit` on `object`, through the five gates, as the tool runs it. */
function agent(state: DagState, object: string, edit: unknown) {
  const spec = editPoseLayerStackMutator.spec.parse({ object, edit });
  return validatePlan(editPoseLayerStackMutator, spec, state, 'edit pose layer stack');
}

const opsOf = (plan: AnimLayerPlan): Op[] => {
  if (!plan.ok) throw new Error(plan.reason);
  return plan.ops;
};

/** Three layers added over the base by the agent: [top, middle, bottom]. */
async function three() {
  const { state: s0, armature, base } = await bar();
  let state = s0;
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const res = agent(state, armature, { op: 'add' });
    if (!res.ok) throw new Error(res.reason);
    state = apply(state, res.ops);
    ids.unshift(poseLayerChain(state.nodes as never, armature).layers[0]);
  }
  return { state, armature, base, ids };
}

describe('#1927 — mutator.pose.editPoseLayerStack is the tab’s own edits (UI == agent)', () => {
  it('is registered with the agent', () => {
    expect(getMutator('mutator.pose.editPoseLayerStack')).toBe(editPoseLayerStackMutator);
  });

  it('add: the same ops as + Add Layer, and the new layer is on top', async () => {
    const { state, armature, base } = await bar();
    const res = agent(state, armature, { op: 'add' });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const ui = addLayerPlan(state, armature);
    expect(res.ops).toEqual(opsOf(ui));
    const after = apply(state, res.ops);
    const id = ui.ok ? ui.nodeId : '';
    expect(poseLayerChain(after.nodes as never, armature).layers).toEqual([id, base]);
    expect(res.warnings).toContain(`added pose layer "${id}" on top of the stack`);
  });

  it('delete: the same ops as the tab’s Delete, and the wire joins back up', async () => {
    const { state, armature, base, ids } = await three();
    const res = agent(state, armature, { op: 'delete', layer: ids[1] });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.ops).toEqual(opsOf(deleteLayerPlan(state, armature, ids[1])));
    const after = apply(state, res.ops);
    expect(poseLayerChain(after.nodes as never, armature).layers).toEqual([ids[0], ids[2], base]);
  });

  it.each<[LayerMove, number, number[]]>([
    ['up', 1, [1, 0, 2]],
    ['down', 1, [0, 2, 1]],
    ['top', 2, [2, 0, 1]],
    ['bottom', 0, [1, 2, 0]],
  ])('move %s: the same ops as the tab’s move, and the order it names', async (to, at, order) => {
    const { state, armature, base, ids } = await three();
    const res = agent(state, armature, { op: 'move', layer: ids[at], to });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.ops).toEqual(opsOf(moveLayerPlan(state, armature, ids[at], to)));
    const after = apply(state, res.ops);
    expect(poseLayerChain(after.nodes as never, armature).layers).toEqual([
      ...order.map((i) => ids[i]),
      base,
    ]);
  });

  it('refuses as the tab refuses, in the tab’s words', async () => {
    const { state, armature, base, ids } = await three();
    const cube = Object.values(state.nodes).find(
      (n) => n.type === 'Object' && n.id !== armature && animLayersView(state, n.id).empty,
    )!.id;
    const cases: Array<[string, unknown, AnimLayerPlan]> = [
      ['not a character', { op: 'add' }, addLayerPlan(state, cube)],
      ['the base is locked', { op: 'delete', layer: base }, deleteLayerPlan(state, armature, base)],
      [
        'the base stays at the bottom',
        { op: 'move', layer: base, to: 'up' },
        moveLayerPlan(state, armature, base, 'up'),
      ],
      [
        'already on top',
        { op: 'move', layer: ids[0], to: 'up' },
        moveLayerPlan(state, armature, ids[0], 'up'),
      ],
      [
        'already the lowest',
        { op: 'move', layer: ids[2], to: 'bottom' },
        moveLayerPlan(state, armature, ids[2], 'bottom'),
      ],
      [
        'not a layer of this character',
        { op: 'delete', layer: cube },
        deleteLayerPlan(state, armature, cube),
      ],
    ];
    for (const [label, edit, ui] of cases) {
      expect(ui.ok, label).toBe(false);
      const object = label === 'not a character' ? cube : armature;
      const res = agent(state, object, edit);
      expect(res.ok, label).toBe(false);
      if (res.ok || ui.ok) continue;
      expect(res.reason, label).toBe(ui.reason);
    }
  });

  it('through the agent’s own tool: the model’s spec parses, plans and reports the new id', async () => {
    const { state, armature } = await bar();
    const r = await proposePlanTool.handler(
      {
        mutator: 'mutator.pose.editPoseLayerStack',
        intent: 'add a layer',
        spec: { object: armature, edit: { op: 'add' } },
      },
      { dagState: state },
    );
    const ui = addLayerPlan(state, armature);
    expect(r.ops).toEqual(opsOf(ui));
    const parsed = JSON.parse(r.text!) as { ok: boolean; warnings: string[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.warnings).toContain(
      `added pose layer "${ui.ok ? ui.nodeId : ''}" on top of the stack`,
    );
  });

  it('refuses an object that is not in the graph by name', async () => {
    const { state } = await bar();
    const res = agent(state, 'nope', { op: 'add' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('object "nope" not in DAG.');
  });
});

describe('#1927 — mutator.pose.setPoseLayerState sets a layer’s mode and name too', () => {
  it('a mode set by the agent is stored as `additive`, the word files and the agent speak', async () => {
    const { state, ids } = await three();
    const spec = setPoseLayerStateMutator.spec.parse({ layerId: ids[0], mode: 'additive' });
    const res = validatePlan(setPoseLayerStateMutator, spec, state, 'mode');
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.ops).toEqual([
      { type: 'setParam', nodeId: ids[0], paramPath: 'mode', value: 'additive' },
    ]);
    const after = apply(state, res.ops);
    expect((after.nodes[ids[0]].params as { mode: string }).mode).toBe('additive');
    // The editor's label is a label only: the stored value is not "combine".
    expect(getNodeType('PoseLayer')?.optionLabels?.mode?.additive).toBe('combine');
    expect(() =>
      setPoseLayerStateMutator.spec.parse({ layerId: ids[0], mode: 'combine' }),
    ).toThrow();
  });

  it('renames a layer, and every field lands in one plan in a fixed order', async () => {
    const { state, ids } = await three();
    const spec = setPoseLayerStateMutator.spec.parse({
      layerId: ids[1],
      name: 'Wave',
      mode: 'override',
      weight: 0.25,
    });
    const res = validatePlan(setPoseLayerStateMutator, spec, state, 'rename');
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.ops.map((o) => (o as { paramPath: string }).paramPath)).toEqual([
      'weight',
      'mode',
      'name',
    ]);
    const after = apply(state, res.ops);
    expect(animLayersView(after, ids[1]).rows.find((r) => r.id === ids[1])?.name).toBe('Wave');
  });

  it('says, without refusing, that an ik layer with no chain solves nothing', async () => {
    const { state, ids } = await three();
    const spec = setPoseLayerStateMutator.spec.parse({ layerId: ids[0], mode: 'ik' });
    const res = validatePlan(setPoseLayerStateMutator, spec, state, 'ik');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings.some((w) => w.includes('names no chain to solve'))).toBe(true);
  });

  it('refuses a plan that sets nothing, naming every field it could set', async () => {
    const { state, ids } = await three();
    const res = validatePlan(setPoseLayerStateMutator, { layerId: ids[0] } as never, state, 'x');
    expect(res.ok).toBe(false);
    if (!res.ok)
      expect(res.reason).toBe('provide at least one of weight / mute / solo / mode / name.');
  });
});
