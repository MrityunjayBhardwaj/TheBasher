// Mutator tests — per-builder determinism, precondition coverage, and
// end-to-end five-gate validator behavior.
//
// REF: P2.5.2 PLAN §5 Wave C; vyapti V13/V14.

import {
  STYLIZED_REALISM_META,
  STYLIZED_REALISM_WORKFLOW,
} from '../../core/comfy/builtinWorkflows';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetRegistryForTests,
  applyOp,
  evaluate,
  emptyDagState,
  type DagState,
} from '../../core/dag';
import { recomposeLightObject } from '../../nodes/lightRecompose';
import { registerAllNodes } from '../../nodes/registerAll';
import { makeSplitCube } from '../../test-utils/splitCube';
import { makeSplitSphere } from '../../test-utils/splitSphere';
import { makeSplitLight } from '../../test-utils/splitLight';
import { makeSplitCamera } from '../../test-utils/splitCamera';
import { dataIdFor } from '../../test-utils/splitKinds';
import { BIND, skinBindSceneOps } from '../../test-utils/skinBindScene';
import { buildDefaultDagState } from '../../core/project/default';
import { selectActiveCameraNode } from '../../app/activeCamera';
import { shotsOf } from '../../app/shots';
import { rawSpringOps } from '../../test-utils/rawSpring';
import { expandClosure } from '../closure/expand';
import {
  __resetMutatorRegistryForTests,
  getMutator,
  listMutators,
  registerAllMutators,
  registerMutator,
  validatePlan,
} from './index';
import { rotateMutator } from './builders/rotate';
import { translateMutator } from './builders/translate';
import { scaleMutator } from './builders/scale';
import { setMaterialColorMutator } from './builders/setMaterialColor';
import { duplicateMutator } from './builders/duplicate';
import { deleteNodeMutator } from './builders/deleteNode';
import { randomizeMutator } from './builders/randomize';
import { addModifierMutator } from './builders/addModifier';
import { addChannelModifierMutator } from './builders/addChannelModifier';
import { setChannelExtendMutator } from './builders/setChannelExtend';
import { setKeyframeInterpMutator } from './builders/setKeyframeInterp';
import { createActionMutator } from './builders/createAction';
import { addStripMutator } from './builders/addStrip';
import { setStripTimingMutator } from './builders/setStripTiming';
import { setStripBlendMutator } from './builders/setStripBlend';
import { setTrackStateMutator } from './builders/setTrackState';
import { setPoseLayerStateMutator } from './builders/setPoseLayerState';
import { buildAddModifierOps, enumerateModifierStack, findConsumer } from '../../app/operatorStack';
import { proposePlanTool, listMutatorsTool } from './tool';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
  __resetMutatorRegistryForTests();
});

/**
 * A SPLIT scene: an `Object` (`box`) posing a `BoxData`, wired into a Scene aggregator.
 *
 * #415 introduced this because `buildScene()` was still on fused `BoxMesh`/`SphereMesh`
 * relics and a modifier stack has nowhere to live under one. #476 has since moved
 * `buildScene()` onto split pairs too, so the two now differ only in POPULATION: this one is
 * a single object, `buildScene()` adds a sibling cube and a sphere. Kept separate so the
 * modifier cases state their own scene rather than inheriting neighbours they do not use.
 */
function buildSplitScene(): { state: DagState; dataId: string } {
  let s = emptyDagState();
  const seeded = makeSplitCube(s, {
    objectId: 'box',
    size: [1, 1, 1],
    color: '#ff0000',
  });
  s = seeded.state;
  s = applyOp(s, { type: 'addNode', nodeId: 'scene', nodeType: 'Scene', params: {} }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'box', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  return { state: s, dataId: seeded.dataId };
}

function buildScene(): DagState {
  // Two cubes and a sphere wired into a Scene aggregator. scene is the
  // anchor output for the project.
  //
  // #476 — split pairs, not fused meshes. This is not cosmetic for a MUTATOR fixture: every
  // builder here routes a write through the ownership oracle (`resolveDataParamOwner` /
  // `resolveExposedTarget`), and on a fused node that oracle answers "the node itself" for
  // every property. So a fused fixture cannot tell a mutator that routes correctly from one
  // that does not route at all — `material` and `size` land on the BoxData, `rotation` and
  // `position` on the Object, and the randomize case below now pins exactly that.
  let s = emptyDagState();
  s = applyOp(s, { type: 'addNode', nodeId: 'scene', nodeType: 'Scene', params: {} }).next;
  s = makeSplitCube(s, {
    objectId: 'box',
    size: [1, 1, 1],
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    color: '#ff0000',
  }).state;
  s = makeSplitCube(s, {
    objectId: 'sibling',
    size: [1, 1, 1],
    position: [3, 0, 0],
    rotation: [0, 0, 0],
    color: '#00ff00',
  }).state;
  s = makeSplitSphere(s, { objectId: 'sphere', radius: 1, position: [0, 2, 0] }).state;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'box', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'sibling', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'sphere', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  s = {
    ...s,
    outputs: { ...s.outputs, scene: { node: 'scene', socket: 'out' } },
  };
  return s;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

describe('mutator catalog', () => {
  it('registerAllMutators registers all first-party mutators', () => {
    registerAllMutators();
    const mutators = listMutators();
    // 30 = 29 + `camera.trajectory` (#774 — A3's build. A named shot becomes a wired,
    // aimed path: a mutator rather than a generation capability, because a trajectory is
    // about five Vec3s and that is what a language model emits well.)
    // 29 = 28 + `animate.poseBone` (#993 — the pose lane's AUTHOR. `PoseOverride` was
    // registered, evaluated and consumed by the render band while NOTHING could bring one
    // into existence; registration and reachability look like one property and are two.)
    // 28 = 29 − `bakeClipOntoRig` (#889 slice 3 — binding a motion no longer bakes a
    // channel onto every bone, so the mutator that did it has no source of truth left
    // to be; a channel is minted per-bone at edit time by `ensureChannelForBone`).
    // (29 was 28 + `setComponentScope` (#667 — named component scopes reach the agent);
    // 28 was 27 + `bakeClipOntoRig`; 27 was 26 + `setObjectSlotMaterial` (#645 P4 — the object-side half of
    // `setMaterialColor`: it re-points ONE slot for one object and leaves the shared data
    // node unwritten). (26 was the prior 21 + the five #283 Phase 4 NLA mutators: 4A
    // createAction+addStrip, 4B setStripTiming+setStripBlend, 4C setTrackState; 21 was 20 +
    // `setKeyframeInterp`; 20 was 19 + `setChannelExtend`; 19 was 18 + `addChannelModifier`;
    // 18 was 17 + `geometry.addModifier`; 17 = pre-#199 18 − `addLayer`.))
    // 30 → 31 at #1242 — `animate.setPoseMemberMode`, a pose layer member's rotation mode.
    // 31 → 32 at #1201 — `animate.renameBone`.
    // 32 → 33 at #1215 — `animate.bakePose`.
    // 33 → 32 at #1053 — `timeline.bakeGltfChannel` retired with the clone road.
    // 32 → 34 at #353 — `constrain` + `unconstrain`, the constraint family's verbs.
    // 34 → 35 at #1445 — `setHidden`, the outliner eye's verb (#334 took the raw op away).
    // 35 → 36 at #1339 — `rig.editSkeleton`, Edit mode's skeleton operations.
    // 36 → 37 at #1510 — `rig.addIk`, Pose mode's Add › IK.
    // 37 → 38 at #1357 — `animate.wrapInRig`, the road in to the Rig node.
    // 38 → 39 at #1353 — `rig.bindSkin`, a mesh bound to an armature.
    // 39 → 41 at #1557 — `graph.collapseToTemplate` + `graph.addTemplateInstance`.
    // 41 → 42 at #1550 — `setOutput`, the display and render flags.
    // 42 → 43 at #1927 — `pose.setPoseLayerState`, a pose layer's weight / mute / solo.
    // 43 → 44 at #1927 — `pose.editPoseLayerStack`, add / delete / move a layer in the stack.
    expect(mutators).toHaveLength(44);
    const names = mutators.map((m) => m.name).sort();
    expect(names).toEqual([
      'mutator.animate.bakePose',
      'mutator.animate.poseBone',
      'mutator.animate.renameBone',
      'mutator.animate.setPoseMemberMode',
      'mutator.animate.wrapInRig',
      'mutator.animation.retarget',
      'mutator.camera.trajectory',
      'mutator.constrain',
      'mutator.deleteNode',
      'mutator.duplicate',
      'mutator.geometry.addModifier',
      'mutator.graph.addTemplateInstance',
      'mutator.graph.collapseToTemplate',
      'mutator.nla.addStrip',
      'mutator.nla.createAction',
      'mutator.nla.setStripBlend',
      'mutator.nla.setStripTiming',
      'mutator.nla.setTrackState',
      'mutator.pose.editPoseLayerStack',
      'mutator.pose.setPoseLayerState',
      'mutator.randomize',
      'mutator.render.addAIPass',
      'mutator.render.addPass',
      'mutator.render.addStitch',
      'mutator.rig.addIk',
      'mutator.rig.bindSkin',
      'mutator.rig.editSkeleton',
      'mutator.rotate',
      'mutator.scale',
      'mutator.setComponentScope',
      'mutator.setHidden',
      'mutator.setMaterialColor',
      'mutator.setObjectSlotMaterial',
      'mutator.setOutput',
      'mutator.shot.create',
      'mutator.timeline.addChannel',
      'mutator.timeline.addChannelModifier',
      'mutator.timeline.keyframe',
      'mutator.timeline.removeKeyframes',
      'mutator.timeline.setChannelExtend',
      'mutator.timeline.setKeyframeInterp',
      'mutator.timeline.simplifyChannel',
      'mutator.translate',
      'mutator.unconstrain',
    ]);
  });

  it('refuses duplicate registration', () => {
    registerMutator(rotateMutator);
    expect(() => registerMutator(rotateMutator)).toThrow(
      'Mutator already registered: mutator.rotate',
    );
  });

  it('getMutator returns undefined for missing names', () => {
    expect(getMutator('nonexistent')).toBeUndefined();
  });

  it('every Mutator carries a specExample that parses through its own spec schema', () => {
    // #23 fix: agent.listMutators returns specExample so the LLM can
    // copy field names instead of guessing. This test guards drift —
    // a Mutator whose specExample stops parsing through its own zod
    // schema (param renamed, type changed) fails CI immediately.
    registerAllMutators();
    for (const m of listMutators()) {
      const parse = m.spec.safeParse(m.specExample);
      expect(
        parse.success,
        `Mutator "${m.name}" specExample failed its own spec.parse: ` +
          (parse.success ? '' : parse.error.message),
      ).toBe(true);
    }
  });

  it('V14: no two Mutators share the same contract signature', () => {
    // Mechanical guard for vyapti V14 (Mutator non-redundancy). Two
    // Mutators with identical (requiredEdges, requiredNodeTypes,
    // preserves, lossy_kinds) tuples are almost always candidates for
    // parameterization rather than fork. This converts V14 from "code
    // review" to observable enforcement at registration time.
    //
    // SIGNATURE WIDENING (issue #60 / hetvabhasa H36, 2026-05-18): the
    // signature now includes the sorted set of `lossy[].kind` strings.
    // Reason: for two Mutators that differ only in what they DESTROY
    // (e.g. append vs delete a sample), the only honest discriminator
    // lives in `lossy`. The pre-widening signature read `preserves`
    // only, so honest delete-class contracts collided and the
    // mechanically-rewarded escape was a false `preserves` token —
    // the gate was green by certifying a lie. Widening the gate's
    // input set is the structural fix; see H36's five-limbed argument.
    //
    // A future deeper check would assert no two Mutators emit the same
    // Op-shape on a probe scene; deferred — see follow-up issue.
    registerAllMutators();
    const seen = new Map<string, string>();
    for (const m of listMutators()) {
      const sig = JSON.stringify({
        requiredEdges: [...m.contract.requiredEdges].sort(),
        requiredNodeTypes: [...m.contract.requiredNodeTypes].sort(),
        preserves: [...m.contract.preserves].sort(),
        lossyKinds: [...(m.contract.lossy ?? []).map((l) => l.kind)].sort(),
      });
      const prior = seen.get(sig);
      expect(
        prior,
        `Mutators "${m.name}" and "${prior}" share the same contract signature ${sig}`,
      ).toBeUndefined();
      seen.set(sig, m.name);
    }
  });
});

// ---------------------------------------------------------------------------
// Per-mutator determinism + behavior
// ---------------------------------------------------------------------------

describe('rotate mutator', () => {
  it('emits a single setParam Op with the additive delta', () => {
    const state = buildScene();
    const result = validatePlan(
      rotateMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 45 },
      state,
      'rotate box',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops).toHaveLength(1);
      const op = result.ops[0];
      expect(op.type).toBe('setParam');
      if (op.type === 'setParam') {
        expect(op.paramPath).toBe('rotation');
        expect(op.value).toEqual([45, 0, 0]);
      }
    }
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = buildScene();
    const a = validatePlan(
      rotateMutator,
      { targetSelectors: ['box'], axis: 'y', deltaDeg: 90 },
      state,
      'r',
    );
    const b = validatePlan(
      rotateMutator,
      { targetSelectors: ['box'], axis: 'y', deltaDeg: 90 },
      state,
      'r',
    );
    expect(a).toEqual(b);
  });

  it('precondition fails for a node with no rotation param', () => {
    const state = buildScene();
    const result = validatePlan(
      rotateMutator,
      { targetSelectors: ['scene'], axis: 'x', deltaDeg: 45 },
      state,
      'rotate scene',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(4);
  });
});

describe('addModifier mutator (geometry OperatorStack — #209)', () => {
  function applyOps(
    state: DagState,
    ops: ReturnType<typeof validatePlan> extends { ops: infer O } ? O : never,
  ): DagState {
    return (ops as { type: string }[]).reduce((s, op) => applyOp(s, op as never).next, state);
  }

  // #498 — the agent half of the accept. `build` throws a "not in DAG" error on a null
  // from the builder, so without this precondition the agent's refusal would arrive as a
  // crash naming the wrong cause. Asked through the same `canModifyGeometry` the builder
  // uses, so the two cannot disagree about what is refusable.
  it('#498 rejects a camera and a light at the precondition gate, with an honest reason', () => {
    const state = buildDefaultDagState();
    for (const target of ['n_camera', 'n_light']) {
      const result = validatePlan(
        addModifierMutator,
        { target, modifierType: 'ArrayModifier', count: 3, offset: [2, 0, 0] },
        state,
        `array the ${target}`,
      );
      expect(result.ok, `${target} must be rejected`).toBe(false);
      if (result.ok) continue;
      // The reason must name the real cause. A generic "not in DAG" would send the agent
      // hunting for a missing node that is right there.
      expect(result.reason).toMatch(/cannot reshape/i);
      expect(result.reason).not.toMatch(/not in DAG/i);
    }
  });

  it('#498 still accepts the split cube — the positive control for the rejection above', () => {
    // Without this, a gate that rejected EVERYTHING would pass the test above.
    const { state } = buildSplitScene();
    const result = validatePlan(
      addModifierMutator,
      { target: 'box', modifierType: 'ArrayModifier', count: 3, offset: [2, 0, 0] },
      state,
      'array the box',
    );
    expect(result.ok).toBe(true);
  });

  it('passes all five gates and wires BoxData → ArrayModifier → Object', () => {
    const { state, dataId } = buildSplitScene();
    const result = validatePlan(
      addModifierMutator,
      { target: 'box', modifierType: 'ArrayModifier', count: 3, offset: [2, 0, 0] },
      state,
      'array the box',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // addNode(ArrayModifier) + disconnect + 2× connect.
    expect(result.ops.some((o) => o.type === 'addNode')).toBe(true);
    const next = applyOps(state, result.ops);
    const stack = enumerateModifierStack(next, dataId);
    expect(stack).toHaveLength(1);
    expect(stack[0].type).toBe('ArrayModifier');
    // #415 — the DATA feeds the modifier; the modifier feeds the OBJECT's `data`. The
    // agent still names the object ("box"), which is what a director would say; the
    // mutator resolves the lane. That resolution is the assertion: naming the object and
    // wiring the object's `out` are exactly what this op must no longer do.
    expect(findConsumer(next, dataId)).toEqual({ node: stack[0].nodeId, socket: 'target' });
    expect(findConsumer(next, stack[0].nodeId)).toEqual({ node: 'box', socket: 'data' });
    // …and the Object is still the scene child, before and after (H218 invariant).
    expect(findConsumer(next, 'box')).toEqual({ node: 'scene', socket: 'children' });
  });

  it('mints a deterministic modifierId (target + short type)', () => {
    const { state } = buildSplitScene();
    const result = validatePlan(
      addModifierMutator,
      { target: 'box', modifierType: 'ArrayModifier' },
      state,
      'array',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const add = result.ops.find((o) => o.type === 'addNode');
    expect(add && add.type === 'addNode' ? add.nodeId : null).toBe('box_array');
  });

  it('precondition fails for an unknown target', () => {
    const { state } = buildSplitScene();
    const result = validatePlan(
      addModifierMutator,
      { target: 'ghost', modifierType: 'ArrayModifier' },
      state,
      'array ghost',
    );
    expect(result.ok).toBe(false);
  });

  it('wires a MirrorModifier with its axis param (and does not leak Array params)', () => {
    const { state, dataId } = buildSplitScene();
    const result = validatePlan(
      addModifierMutator,
      // offset is Array's Vec3 param — it must NOT reach the Mirror node (whose
      // schema expects a scalar offset). Only `axis` is relevant to a Mirror.
      { target: 'box', modifierType: 'MirrorModifier', axis: 'z', offset: [2, 0, 0] },
      state,
      'mirror the box',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const add = result.ops.find((o) => o.type === 'addNode');
    expect(add && add.type === 'addNode' ? add.params : null).toEqual({ axis: 'z' });
    const next = applyOps(state, result.ops);
    const stack = enumerateModifierStack(next, dataId);
    expect(stack).toHaveLength(1);
    expect(stack[0].type).toBe('MirrorModifier');
  });
});

describe('addChannelModifier mutator (F-Modifier stack — #281 / V88 D2)', () => {
  function applyOps(state: DagState, ops: { type: string }[]): DagState {
    return ops.reduce((s, op) => applyOp(s, op as never).next, state);
  }
  function channelScene(
    type: 'KeyframeChannelNumber' | 'KeyframeChannelVec3',
    modifiers?: unknown[],
  ): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: type,
      params: {
        name: 'val',
        target: 'box',
        paramPath: type === 'KeyframeChannelVec3' ? 'position' : 'opacity',
        keyframes:
          type === 'KeyframeChannelVec3'
            ? [{ time: 0, value: [5, 0, 0], easing: 'linear' }]
            : [{ time: 0, value: 5, easing: 'linear' }],
        ...(modifiers ? { modifiers } : {}),
      },
    }).next;
    return s;
  }

  it('appends a defaulted noise modifier via one setParam("modifiers")', () => {
    const state = channelScene('KeyframeChannelNumber');
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'noise' },
      state,
      'add noise',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(1);
    const op = r.ops[0];
    expect(op.type === 'setParam' && op.paramPath).toBe('modifiers');
    if (op.type !== 'setParam') return;
    const mods = op.value as Array<{ type: string; strength: number }>;
    expect(mods).toHaveLength(1);
    // defaultModifier('noise') defaults — the single wiring authority.
    expect(mods[0].type).toBe('noise');
    expect(mods[0].strength).toBe(1);
  });

  it('applies overrides onto the default (author a tuned modifier in one call)', () => {
    const state = channelScene('KeyframeChannelNumber');
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'noise', overrides: { strength: 3, offset: 10 } },
      state,
      'add tuned noise',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const m = (r.ops[0].value as Array<Record<string, number>>)[0];
    expect(m.strength).toBe(3);
    expect(m.offset).toBe(10);
    expect(m.scale).toBe(1); // untouched default preserved
  });

  it('appends to an existing stack, preserving order', () => {
    const state = channelScene('KeyframeChannelNumber', [
      { type: 'noise', blend: 'add', strength: 1, scale: 1, phase: 0, offset: 0, depth: 1 },
    ]);
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'generator' },
      state,
      'append generator',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const mods = r.ops[0].value as Array<{ type: string }>;
    expect(mods.map((m) => m.type)).toEqual(['noise', 'generator']);
  });

  it('inserts at an explicit index', () => {
    const state = channelScene('KeyframeChannelNumber', [
      { type: 'generator', additive: true, coefficients: [0, 1] },
    ]);
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'noise', index: 0 },
      state,
      'prepend noise',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const mods = r.ops[0].value as Array<{ type: string }>;
    expect(mods.map((m) => m.type)).toEqual(['noise', 'generator']);
  });

  it('rejects an out-of-range index', () => {
    const state = channelScene('KeyframeChannelNumber');
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'noise', index: 5 },
      state,
      'bad index',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects an override that violates the modifier schema', () => {
    const state = channelScene('KeyframeChannelNumber');
    // depth is int 1..8; 99 is out of range → merged modifier fails FModifierSchema.
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'noise', overrides: { depth: 99 } },
      state,
      'bad override',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects a channel type with no modifier stack (Quat)', () => {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'qch',
      nodeType: 'KeyframeChannelQuat',
      params: { name: 'rot', target: 'box', paramPath: 'quaternion' },
    }).next;
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'qch', modifierType: 'noise' },
      s,
      'quat noise',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects an unknown channel', () => {
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ghost', modifierType: 'noise' },
      buildSceneWithTime(),
      'ghost',
    );
    expect(r.ok).toBe(false);
  });

  it('works on a Vec3 channel (per-component stack)', () => {
    const state = channelScene('KeyframeChannelVec3');
    const r = validatePlan(
      addChannelModifierMutator,
      { channelId: 'ch', modifierType: 'stepped' },
      state,
      'vec3 stepped',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const next = applyOps(state, r.ops as { type: string }[]);
    const mods = (next.nodes['ch'].params as { modifiers: Array<{ type: string }> }).modifiers;
    expect(mods.map((m) => m.type)).toEqual(['stepped']);
  });

  it('is deterministic (same spec → identical ops)', () => {
    const state = channelScene('KeyframeChannelNumber');
    const spec = { channelId: 'ch', modifierType: 'noise' as const, overrides: { strength: 2 } };
    const a = validatePlan(addChannelModifierMutator, spec, state, 'x');
    const b = validatePlan(addChannelModifierMutator, spec, state, 'x');
    expect(a.ok && b.ok && JSON.stringify(a.ops) === JSON.stringify(b.ops)).toBe(true);
  });
});

describe('setChannelExtend mutator (per-side extrapolation — #281 / V88 D1)', () => {
  function channelScene(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: {
        name: 'val',
        target: 'box',
        paramPath: 'opacity',
        keyframes: [{ time: 0, value: 5, easing: 'linear' }],
      },
    }).next;
    return s;
  }

  it('sets both sides via setParam(extendBefore)+(extendAfter)', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'ch', before: 'slope', after: 'hold' },
      channelScene(),
      'extend',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toEqual([
      { type: 'setParam', nodeId: 'ch', paramPath: 'extendBefore', value: 'slope' },
      { type: 'setParam', nodeId: 'ch', paramPath: 'extendAfter', value: 'hold' },
    ]);
  });

  it('emits only the provided side', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'ch', after: 'slope' },
      channelScene(),
      'after only',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toEqual([
      { type: 'setParam', nodeId: 'ch', paramPath: 'extendAfter', value: 'slope' },
    ]);
  });

  it('rejects a spec with neither side (gate 2)', () => {
    const r = validatePlan(setChannelExtendMutator, { channelId: 'ch' }, channelScene(), 'none');
    expect(r.ok).toBe(false);
  });

  it('rejects an unknown channel', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'ghost', before: 'hold' },
      buildSceneWithTime(),
      'ghost',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects a channel type with no extend rule (Quat)', () => {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'qch',
      nodeType: 'KeyframeChannelQuat',
      params: { name: 'rot', target: 'box', paramPath: 'quaternion' },
    }).next;
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'qch', after: 'slope' },
      s,
      'quat extend',
    );
    expect(r.ok).toBe(false);
  });

  // #289 — per-axis targeting on a vec channel.
  function vec3ChannelScene(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'vch',
      nodeType: 'KeyframeChannelVec3',
      params: {
        name: 'pos',
        target: 'box',
        paramPath: 'position',
        keyframes: [{ time: 0, value: [0, 0, 0], easing: 'linear' }],
      },
    }).next;
    return s;
  }

  it('axis: writes a dense axisExtend array, target axis set, others null', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'vch', axis: 0, after: 'slope' },
      vec3ChannelScene(),
      'per-axis',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // before omitted → falls back to the channel-level 'hold'; other axes stay null.
    expect(r.ops).toEqual([
      {
        type: 'setParam',
        nodeId: 'vch',
        paramPath: 'axisExtend',
        value: [{ before: 'hold', after: 'slope' }, null, null],
      },
    ]);
  });

  it('axis: rejects a scalar Number channel (no axes)', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'ch', axis: 0, after: 'slope' },
      channelScene(),
      'axis on scalar',
    );
    expect(r.ok).toBe(false);
  });

  it('axis: rejects an out-of-range index', () => {
    const r = validatePlan(
      setChannelExtendMutator,
      { channelId: 'vch', axis: 3, after: 'slope' },
      vec3ChannelScene(),
      'axis oor',
    );
    expect(r.ok).toBe(false);
  });
});

describe('setKeyframeInterp mutator (per-keyframe interp/ease/handle — #281 / V88 D1)', () => {
  function channelScene(
    keys: Array<{ time: number; value: number; easing?: string; handleType?: string }>,
  ): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: {
        name: 'val',
        target: 'box',
        paramPath: 'opacity',
        keyframes: keys.map((k) => ({
          time: k.time,
          value: k.value,
          easing: k.easing ?? 'linear',
          ...(k.handleType ? { handleType: k.handleType } : {}),
        })),
      },
    }).next;
    return s;
  }

  it('sets easing on ALL keys, preserving time + value', () => {
    const state = channelScene([
      { time: 0, value: 0 },
      { time: 1, value: 10 },
    ]);
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'ch', scope: 'all', easing: 'back', ease: 'out' },
      state,
      'ease all',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const next = r.ops[0].value as Array<{
      time: number;
      value: number;
      easing: string;
      ease: string;
    }>;
    expect(next).toEqual([
      { time: 0, value: 0, easing: 'back', ease: 'out' },
      { time: 1, value: 10, easing: 'back', ease: 'out' },
    ]);
  });

  it('sets interp on only the key AT a given time (scope {time})', () => {
    const state = channelScene([
      { time: 0, value: 0 },
      { time: 1, value: 10 },
    ]);
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'ch', scope: { time: 1 }, easing: 'constant' },
      state,
      'step the second key',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const next = r.ops[0].value as Array<{ time: number; easing: string }>;
    expect(next.map((k) => k.easing)).toEqual(['linear', 'constant']);
  });

  it('sets handleType without touching easing', () => {
    const state = channelScene([{ time: 0, value: 0, easing: 'cubic' }]);
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'ch', handleType: 'auto' },
      state,
      'handle',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const k = (r.ops[0].value as Array<{ easing: string; handleType: string }>)[0];
    expect(k.easing).toBe('cubic'); // untouched
    expect(k.handleType).toBe('auto');
  });

  it('rejects a spec with no interp field (defense-in-depth)', () => {
    const state = channelScene([{ time: 0, value: 0 }]);
    const r = validatePlan(setKeyframeInterpMutator, { channelId: 'ch' }, state, 'noop');
    expect(r.ok).toBe(false);
  });

  it('rejects scope {time} when no key is at that time', () => {
    const state = channelScene([{ time: 0, value: 0 }]);
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'ch', scope: { time: 5 }, easing: 'back' },
      state,
      'missing key',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects an empty channel', () => {
    const state = channelScene([]);
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'ch', easing: 'back' },
      state,
      'empty',
    );
    expect(r.ok).toBe(false);
  });

  // A quaternion channel takes 'constant' (glTF STEP) alongside linear/cubic, and
  // refuses — by name — the curves and handles that only shape a scalar value.
  function quatScene(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'qch',
      nodeType: 'KeyframeChannelQuat',
      params: {
        name: 'rot',
        target: 'box',
        paramPath: 'quaternion',
        keyframes: [
          { time: 0, value: [0, 0, 0, 1], easing: 'linear' },
          { time: 1, value: [0, 0.7071, 0, 0.7071], easing: 'linear' },
        ],
      },
    }).next;
    return s;
  }

  it("sets 'constant' on a Quat channel's keys", () => {
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'qch', scope: 'all', easing: 'constant' },
      quatScene(),
      'step the rotation',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const next = r.ops[0].value as Array<{ easing: string }>;
    expect(next.map((k) => k.easing)).toEqual(['constant', 'constant']);
  });

  it.each([
    [{ easing: 'back' as const }, /easing` must be one of linear, cubic, constant/],
    [{ easing: 'constant' as const, ease: 'out' as const }, /no `ease` or `handleType`/],
    [{ handleType: 'auto' as const }, /no `ease` or `handleType`/],
  ])('refuses %o on a Quat channel by name', (fields, reason) => {
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'qch', scope: 'all' as const, ...fields },
      quatScene(),
      'quat interp',
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(JSON.stringify(r)).toMatch(reason);
  });

  it('still refuses a Color channel', () => {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'cch',
      nodeType: 'KeyframeChannelColor',
      params: {
        name: 'col',
        target: 'box',
        paramPath: 'color',
        keyframes: [{ time: 0, value: '#ff0000', easing: 'linear' }],
      },
    }).next;
    const r = validatePlan(
      setKeyframeInterpMutator,
      { channelId: 'cch', scope: 'all', easing: 'constant' },
      s,
      'color interp',
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(JSON.stringify(r)).toMatch(/apply only to KeyframeChannel/);
  });

  it('is deterministic (same spec → identical ops)', () => {
    const state = channelScene([{ time: 0, value: 0 }]);
    const spec = { channelId: 'ch', easing: 'sine' as const, ease: 'inout' as const };
    const a = validatePlan(setKeyframeInterpMutator, spec, state, 'x');
    const b = validatePlan(setKeyframeInterpMutator, spec, state, 'x');
    expect(a.ok && b.ok && JSON.stringify(a.ops) === JSON.stringify(b.ops)).toBe(true);
  });
});

describe('translate mutator', () => {
  it('adds delta to position', () => {
    const state = buildScene();
    const result = validatePlan(
      translateMutator,
      { targetSelectors: ['box'], delta: [5, 0, 0] },
      state,
      't',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const op = result.ops[0];
      if (op.type === 'setParam') expect(op.value).toEqual([5, 0, 0]);
    }
  });
});

describe('scale mutator', () => {
  it('scales BoxMesh size by uniform factor', () => {
    const state = buildScene();
    const result = validatePlan(scaleMutator, { targetSelectors: ['box'], factor: 2 }, state, 's');
    expect(result.ok).toBe(true);
    if (result.ok) {
      const op = result.ops[0];
      if (op.type === 'setParam') {
        expect(op.paramPath).toBe('size');
        expect(op.value).toEqual([2, 2, 2]);
      }
    }
  });

  it('scales SphereMesh radius', () => {
    const state = buildScene();
    const result = validatePlan(
      scaleMutator,
      { targetSelectors: ['sphere'], factor: 3 },
      state,
      's',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const op = result.ops[0];
      if (op.type === 'setParam') {
        expect(op.paramPath).toBe('radius');
        expect(op.value).toBe(3);
      }
    }
  });

  it('precondition fails for a node with no size or radius', () => {
    const state = buildScene();
    const result = validatePlan(
      scaleMutator,
      { targetSelectors: ['scene'], factor: 2 },
      state,
      's',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(4);
  });
});

describe('setMaterialColor mutator', () => {
  it('writes material.color for meshes', () => {
    const state = buildScene();
    const result = validatePlan(
      setMaterialColorMutator,
      { targetSelectors: ['box'], color: '#0000ff' },
      state,
      'paint',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const op = result.ops[0];
      if (op.type === 'setParam') {
        expect(op.paramPath).toBe('material.base.color');
        expect(op.value).toBe('#0000ff');
      }
    }
  });

  it('rejects non-hex color via spec validation', () => {
    // Spec validation lives at the tool boundary (proposePlanTool gate 2).
    // The validatePlan helper assumes a parsed spec, but we can exercise
    // the tool directly to confirm.
    expect(() =>
      setMaterialColorMutator.spec.parse({ targetSelectors: ['box'], color: 'red' }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// object↔data split (#365 Phase 5a Slice 1c) — the data-param mutators reach
// through an Object's `data` edge to the BoxData that owns material + size, so
// "make the cube red" / "double the cube" target the data node, not the pose.
// ---------------------------------------------------------------------------

/** An Object (pose) wired to a BoxData (geometry + material) and into a Scene. */
function buildSplitObjectScene(): DagState {
  let s = emptyDagState();
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'data',
    nodeType: 'BoxData',
    params: { size: [1, 1, 1], material: { name: 'default', base: { color: '#ff0000' } } },
  }).next;
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'obj',
    nodeType: 'Object',
    params: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'data', socket: 'out' },
    to: { node: 'obj', socket: 'data' },
  }).next;
  s = applyOp(s, { type: 'addNode', nodeId: 'scene', nodeType: 'Scene', params: {} }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'obj', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  return { ...s, outputs: { ...s.outputs, scene: { node: 'scene', socket: 'out' } } };
}

describe('split-Object data-param mutators reach the BoxData (#365)', () => {
  it('setMaterialColor writes material.base.color on the DATA node, not the Object', () => {
    const state = buildSplitObjectScene();
    const result = validatePlan(
      setMaterialColorMutator,
      { targetSelectors: ['obj'], color: '#0000ff' },
      state,
      'paint',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ops).toHaveLength(1);
    const op = result.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('data');
    expect(op.paramPath).toBe('material.base.color');
    expect(op.value).toBe('#0000ff');
  });

  it('scale multiplies size on the DATA node, not the Object', () => {
    const state = buildSplitObjectScene();
    const result = validatePlan(scaleMutator, { targetSelectors: ['obj'], factor: 2 }, state, 's');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const op = result.ops.find((o) => o.type === 'setParam');
    if (op?.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('data');
    expect(op.paramPath).toBe('size');
    expect(op.value).toEqual([2, 2, 2]);
  });

  it('randomize color + scale target the DATA node', () => {
    const state = buildSplitObjectScene();
    const result = validatePlan(
      randomizeMutator,
      {
        targetSelectors: ['obj'],
        properties: ['color', 'scale'],
        ranges: {
          color: { h: [0, 360], s: [0.5, 1], l: [0.4, 0.6] },
          scale: { factor: [1.5, 1.5] },
        },
        seed: 7,
      },
      state,
      'r',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const op of result.ops) {
      if (op.type === 'setParam') expect(op.nodeId).toBe('data');
    }
    const paths = result.ops.filter((o) => o.type === 'setParam').map((o) => o.paramPath);
    expect(paths).toContain('material.base.color');
    expect(paths).toContain('size');
  });
});

// ---------------------------------------------------------------------------
// object↔data split for the SPHERE (#384 Stage C · C1) — the geometry mutators
// reach through an Object's `data` edge to the SphereData that owns `radius`, so
// "double the sphere" targets the data node, not the pose. Mirrors the BoxData
// block above; the split-cube tests are the CONTROL that the untouched `size`
// road still lands on the BoxData.
// ---------------------------------------------------------------------------

/** An Object (pose) wired to a SphereData (geometry + material) and into a Scene.
 *  radius is 1.3 — deliberately NOT the 0.5 default, so a dropped/mis-targeted
 *  param cannot read back as the fallback and pass vacuously. */
function buildSplitSphereScene(): DagState {
  let s = emptyDagState();
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'sdata',
    nodeType: 'SphereData',
    params: {
      radius: 1.3,
      widthSegments: 24,
      heightSegments: 16,
      material: { name: 'default', base: { color: '#88aaff' } },
    },
  }).next;
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'sobj',
    nodeType: 'Object',
    params: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'sdata', socket: 'out' },
    to: { node: 'sobj', socket: 'data' },
  }).next;
  s = applyOp(s, { type: 'addNode', nodeId: 'scene', nodeType: 'Scene', params: {} }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'sobj', socket: 'out' },
    to: { node: 'scene', socket: 'children' },
  }).next;
  return { ...s, outputs: { ...s.outputs, scene: { node: 'scene', socket: 'out' } } };
}

describe('split-Object radius mutators reach the SphereData (#384)', () => {
  it('scale multiplies radius on the DATA node, not the Object', () => {
    const state = buildSplitSphereScene();
    const result = validatePlan(scaleMutator, { targetSelectors: ['sobj'], factor: 2 }, state, 's');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const op = result.ops.find((o) => o.type === 'setParam');
    if (op?.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('sdata');
    expect(op.paramPath).toBe('radius');
    expect(op.value).toBeCloseTo(2.6); // 1.3 × 2
  });

  it('randomize scale targets radius on the DATA node', () => {
    const state = buildSplitSphereScene();
    const result = validatePlan(
      randomizeMutator,
      {
        targetSelectors: ['sobj'],
        properties: ['scale'],
        ranges: { scale: { factor: [1.5, 1.5] } },
        seed: 9,
      },
      state,
      'r',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const op = result.ops.find((o) => o.type === 'setParam');
    if (op?.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('sdata');
    expect(op.paramPath).toBe('radius');
  });
});

// ---------------------------------------------------------------------------
// #592 — the colour road reaches a split light's LightData
//
// Asked at the OBJECT throughout, because that is the half a director can name: `identify`
// returns the Object for "the point light", so the Object is the only id these mutators are
// ever handed in production. The LightData half was never broken and is not the claim.
// ---------------------------------------------------------------------------

describe('colour mutators reach a split light’s LightData (#592)', () => {
  function sceneWithSplitLight(): DagState {
    return makeSplitLight(emptyDagState(), {
      objectId: 'light',
      lightKind: 'Directional',
      position: [5, 5, 5],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      shading: { intensity: 1, color: '#ffffff' },
    }).state;
  }

  it('setMaterialColor writes color on the LightData, not the Object', () => {
    const result = validatePlan(
      setMaterialColorMutator,
      { targetSelectors: ['light'], color: '#00ff00' },
      sceneWithSplitLight(),
      'paint',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ops).toHaveLength(1);
    const op = result.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('light_data');
    expect(op.paramPath).toBe('color');
    expect(op.value).toBe('#00ff00');
  });

  it('randomize color emits against the LightData', () => {
    const result = validatePlan(
      randomizeMutator,
      {
        targetSelectors: ['light'],
        properties: ['color'] as const,
        ranges: {
          color: {
            h: [0, 360] as [number, number],
            s: [0.5, 1] as [number, number],
            l: [0.4, 0.6] as [number, number],
          },
        },
        seed: 42,
      },
      sceneWithSplitLight(),
      'r',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ops).toHaveLength(1);
    const op = result.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.nodeId).toBe('light_data');
    expect(op.paramPath).toBe('color');
  });

  // The write must actually LAND. A gate that passes and an op that addresses a param the
  // node does not have would satisfy both cases above and change nothing on screen — the
  // shape #394 recorded (success reported, nothing done). Applying the op closes that.
  it('the emitted op applies, and the LightData carries the new colour', () => {
    const state = sceneWithSplitLight();
    const result = validatePlan(
      setMaterialColorMutator,
      { targetSelectors: ['light'], color: '#123456' },
      state,
      'paint',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    let next = state;
    for (const op of result.ops) next = applyOp(next, op).next;

    expect((next.nodes.light_data.params as { color?: string }).color).toBe('#123456');
    // And the Object did NOT grow a stray colour param on the way.
    expect((next.nodes.light.params as { color?: string }).color).toBeUndefined();

    // THEIR SIDE OF THE BOUNDARY. The param store landing is my side; what the renderer
    // consumes is the recomposed flat LightValue, which is where a write that reached the
    // right node but the wrong FIELD would still read as the old colour.
    const light = recomposeLightObject(evaluate(next, 'light').value);
    expect(light?.color).toBe('#123456');
  });
});

// ---------------------------------------------------------------------------
// randomize mutator — P7.2 / issue #26 path B
//
// Per-target randomization across {color, rotation, scale}. ONE call emits
// N × P ops in one atomic dispatch. Optional `seed` makes the entire
// sequence byte-identically reproducible via mulberry32.
//
// Tests cover D-01..D-10 (CONTEXT.md verbatim):
//   #1  emits N × P ops in spec order (target-outer × property-inner)
//   #2  seed determinism — twice-call returns byte-identical Op[]
//   #3  no seed — twice-call returns DIFFERENT Op[] (seed actually toggles)
//   #4  hue wrap: h:[350, 10] produces samples in [350,360) ∪ [0,10]
//   #5  bounds validation (zod / superRefine — D-08)
//   #6  per-property precondition reject — gate 4 names the (target, property) pair (D-10)
//   #7  atomic dispatch through agent path — proposePlanTool returns ok with N × P ops (D-07)
//   #8  D-05 hard scope: 'position' not in PropertyName enum
// ---------------------------------------------------------------------------

// Local helper: pure hex → HSL (re-parse the sampled hex back into HSL
// for the hue-wrap assertion. Standard RGB → HSL with no randomness.)
function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`hexToHsl: bad hex ${hex}`);
  const r = parseInt(m[1], 16) / 255;
  const g = parseInt(m[2], 16) / 255;
  const b = parseInt(m[3], 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, l };
}

// Local helper: scene with `box` (a split cube — material+rotation+size all
// compatible) and `light` (a split directional light — has color + rotation +
// scale vec3, but NO `size` and NO `radius`, so `canScale` returns
// false → mixed-compatibility scene exercises D-10 gate-4 reject).
function buildSceneWithLight(): DagState {
  let s = emptyDagState();
  s = makeSplitCube(s, {
    objectId: 'box',
    size: [1, 1, 1],
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    color: '#ff0000',
  }).state;
  s = makeSplitLight(s, {
    objectId: 'light',
    lightKind: 'Directional',
    position: [5, 5, 5],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    shading: { intensity: 1, color: '#ffffff' },
  }).state;
  return s;
}

describe('randomize mutator', () => {
  // D-01..D-02 default-spec helper — full 3-property spec on box+sibling.
  function fullSpec(seed?: number) {
    return {
      targetSelectors: ['box', 'sibling'],
      properties: ['color', 'rotation', 'scale'] as const,
      ranges: {
        color: {
          h: [0, 360] as [number, number],
          s: [0.5, 1] as [number, number],
          l: [0.4, 0.6] as [number, number],
        },
        rotation: { axis: 'random' as const, degRange: [0, 360] as [number, number] },
        scale: { factor: [0.5, 1.5] as [number, number] },
      },
      ...(seed !== undefined ? { seed } : {}),
    };
  }

  // ---- #1 spec-order N × P op stream ----
  it('emits N × P ops in spec order (target-outer × property-inner)', () => {
    // box + sibling are both BoxMesh (all three properties compatible).
    // Deliberately NOT including `sphere` — SphereMesh lacks vec3
    // rotation, so under D-10 the call would gate-4-reject naming
    // (sphere, rotation), making a 9-op assertion unreachable.
    const state = buildScene();
    const result = validatePlan(randomizeMutator, fullSpec(42), state, 'r');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // N × P = 2 × 3 = 6 ops.
    expect(result.ops).toHaveLength(6);
    // Spec-order contract: outer = targetSelectors, inner = properties.
    // First 3 ops target `box` (color → rotation → scale paramPaths),
    // next 3 target `sibling`.
    const opPairs = result.ops.map((op) => {
      if (op.type !== 'setParam') throw new Error('unexpected non-setParam op');
      return { nodeId: op.nodeId, paramPath: op.paramPath };
    });
    // The nodeIds are the interesting half. Spec order still governs the SEQUENCE, but each
    // op lands on the node that OWNS its property: material and size on the BoxData, rotation
    // on the Object. On the fused fixture this file used to carry, all six read 'box'/'sibling'
    // — so the assertion could not tell a builder that resolves ownership from one that just
    // writes to the target it was handed.
    expect(opPairs).toEqual([
      { nodeId: dataIdFor('box'), paramPath: 'material.base.color' },
      { nodeId: 'box', paramPath: 'rotation' },
      { nodeId: dataIdFor('box'), paramPath: 'size' },
      { nodeId: dataIdFor('sibling'), paramPath: 'material.base.color' },
      { nodeId: 'sibling', paramPath: 'rotation' },
      { nodeId: dataIdFor('sibling'), paramPath: 'size' },
    ]);
  });

  // ---- #2 seed determinism — byte-identical ----
  it('seed determinism — twice-call returns byte-identical Op[]', () => {
    const state = buildScene();
    const a = validatePlan(randomizeMutator, fullSpec(42), state, 'r');
    const b = validatePlan(randomizeMutator, fullSpec(42), state, 'r');
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(JSON.stringify(a.ops)).toBe(JSON.stringify(b.ops));
  });

  // ---- #3 no seed — DIFFERENT (proves seed actually toggles) ----
  it('no seed — twice-call returns DIFFERENT Op[] (rules out vacuous determinism)', () => {
    const state = buildScene();
    const a = validatePlan(randomizeMutator, fullSpec(), state, 'r');
    const b = validatePlan(randomizeMutator, fullSpec(), state, 'r');
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    // With wide ranges (h:[0,360], degRange:[0,360], factor:[0.5,1.5])
    // across 6 ops, collision probability under double-Math.random is
    // negligibly small. If this ever flakes in CI, prefer "at least one
    // op differs" over the strict equality form.
    expect(JSON.stringify(a.ops)).not.toBe(JSON.stringify(b.ops));
  });

  // ---- #4 hue wrap ----
  it('hue wrap: h:[350, 10] produces samples in [350,360) ∪ [0,10]', () => {
    const state = buildScene();
    let lowBand = 0; // [0, 10]
    let highBand = 0; // [350, 360)
    let observedMin = 360;
    let observedMax = 0;
    for (let i = 0; i < 50; i++) {
      const spec = {
        targetSelectors: ['box'],
        properties: ['color'] as const,
        ranges: {
          color: {
            h: [350, 10] as [number, number],
            s: [1, 1] as [number, number],
            l: [0.5, 0.5] as [number, number],
          },
        },
        seed: 1000 + i,
      };
      const r = validatePlan(randomizeMutator, spec, state, 'wrap');
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.ops).toHaveLength(1);
      const op = r.ops[0];
      if (op.type !== 'setParam' || typeof op.value !== 'string') continue;
      const { h } = hexToHsl(op.value);
      // Round-trip from hex (8-bit per channel) introduces small
      // rounding; widen the assertion bands by ±2° to absorb it.
      if (h <= 12) lowBand++;
      else if (h >= 348) highBand++;
      observedMin = Math.min(observedMin, h);
      observedMax = Math.max(observedMax, h);
      expect(h <= 12 || h >= 348).toBe(true);
    }
    // Sanity: 50 samples should cover BOTH bands (wrap actually fires).
    expect(lowBand).toBeGreaterThan(0);
    expect(highBand).toBeGreaterThan(0);
    expect(lowBand + highBand).toBe(50);
    // Log for the executor's verify observation.
    void observedMin;
    void observedMax;
  });

  // ---- #5 bounds validation (D-08) ----
  it('bounds validation — zod / superRefine rejects bad specs', () => {
    const base = {
      targetSelectors: ['box'],
      ranges: {
        color: { h: [0, 360], s: [0, 1], l: [0, 1] },
        rotation: { axis: 'y', degRange: [0, 90] },
        scale: { factor: [0.5, 1.5] },
      },
    };
    // empty properties[]
    expect(randomizeMutator.spec.safeParse({ ...base, properties: [] }).success).toBe(false);
    // duplicate properties
    expect(
      randomizeMutator.spec.safeParse({ ...base, properties: ['color', 'color'] }).success,
    ).toBe(false);
    // properties=['color'] but ranges.color missing
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['color'],
        ranges: {},
      }).success,
    ).toBe(false);
    // ranges.color.s: min > max
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['color'],
        ranges: { color: { h: [0, 360], s: [0.8, 0.2], l: [0, 1] } },
      }).success,
    ).toBe(false);
    // factor [0, 1] — zero not positive
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['scale'],
        ranges: { scale: { factor: [0, 1] } },
      }).success,
    ).toBe(false);
    // factor [-1, 1] — negative
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['scale'],
        ranges: { scale: { factor: [-1, 1] } },
      }).success,
    ).toBe(false);
    // factor [2, 1] — min > max
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['scale'],
        ranges: { scale: { factor: [2, 1] } },
      }).success,
    ).toBe(false);
    // hue [350, 10] MUST parse success (wrap is intended; D-01)
    expect(
      randomizeMutator.spec.safeParse({
        targetSelectors: ['box'],
        properties: ['color'],
        ranges: { color: { h: [350, 10], s: [0, 1], l: [0, 1] } },
      }).success,
    ).toBe(true);
  });

  // ---- #6 D-10 per-property precondition reject ----
  it('per-property precondition rejects the WHOLE call at gate 4 naming the incompatible (target, property) pair', () => {
    // A light has rotation but NO size and NO radius → canScale returns false → 'scale' is
    // the incompatible property for the `light` target.
    //
    // 'color' is deliberately NOT in this spec, though it was before the fixtures moved to
    // split pairs. It was dropped because a split light's colour probe was ALSO failing then,
    // wrongly and for an unrelated reason — it read `color` off the Object while the split put
    // it on the LightData — so this case was rejecting on the first incompatible property and
    // quietly not testing the one it names. #592 has since fixed that probe, and colour is now
    // COMPATIBLE with a light, which is the second reason to leave it out: putting it back
    // would assert nothing. Scale is the durable claim, so scale is what it asks.
    const state = buildSceneWithLight();
    const spec = {
      targetSelectors: ['box', 'light'],
      properties: ['rotation', 'scale'] as const,
      ranges: {
        rotation: { axis: 'y' as const, degRange: [0, 90] as [number, number] },
        scale: { factor: [0.5, 1.5] as [number, number] },
      },
      seed: 42,
    };
    const result = validatePlan(randomizeMutator, spec, state, 'mixed');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // D-10: gate 4, reason names the incompatible target AND the
    // property. Zero ops emitted (no silent partial mutation).
    expect(result.gate).toBe(4);
    expect(result.label).toBe('precondition');
    expect(result.reason.includes('light')).toBe(true);
    expect(result.reason.includes('scale')).toBe(true);
    // Anti-silent-skip property — the call did NOT emit 4 ops (color +
    // rotation for box AND light, plus scale for box only). No partial.
    // MutatorRejection carries no `ops` field; presence confirms reject.
  });

  // ---- #7 atomic dispatch through agent path (D-07) ----
  it('atomic dispatch through agent path — proposePlanTool returns ok with N × P ops', () => {
    // One propose+accept → ONE undo entry (the orchestrator forwards
    // `result.ops` to useDiffStore.propose with the closureSpec
    // reconstructed from `closureRoots`/`closureFollowedEdges`). D-07.
    registerAllMutators();
    const state = buildScene();
    const r = proposePlanTool.handler(
      {
        mutator: 'mutator.randomize',
        spec: fullSpec(42),
        intent: 'randomize the pair',
      },
      { dagState: state },
    );
    expect(r.ops).toHaveLength(6);
    const parsed = JSON.parse(r.text!) as {
      ok: boolean;
      closureRoots: string[];
      mutator: string;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.mutator).toBe('mutator.randomize');
    expect(parsed.closureRoots).toEqual(['box', 'sibling']);
  });

  // ---- #8 D-05 hard scope: 'position' not in PropertyName ----
  it('D-05 hard scope: PropertyName enum rejects "position"', () => {
    // ScatterNode owns position-randomization; randomize.PropertyName
    // is strictly {color, rotation, scale}.
    const r = randomizeMutator.spec.safeParse({
      targetSelectors: ['box'],
      properties: ['position'],
      ranges: {},
    });
    expect(r.success).toBe(false);
  });
});

// A cube sprung to a Null: driver ← Solver ← a nine-node sub-network (#1560, #1561).
const sprungScene = (): DagState => {
  let s = buildDefaultDagState();
  for (const op of [
    { type: 'addNode', nodeId: 'ctl', nodeType: 'Null', params: {} },
    {
      type: 'connect',
      from: { node: 'ctl', socket: 'out' },
      to: { node: 'n_scene', socket: 'children' },
    },
  ] as Op[])
    s = applyOp(s, op).next;
  const built = {
    ops: rawSpringOps(s, {
      targetId: 'n_box',
      controllerId: 'ctl',
      idFor: (k) => `sp_${k}`,
    }),
  };
  return built.ops.reduce((acc, op) => applyOp(acc, op).next, s);
};

describe('duplicate mutator', () => {
  it('emits addNode + connect chain into the same consumer', () => {
    // #437 — the agent now delegates to the shared buildDuplicateNodesOps, so the
    // clone id follows the outliner's `_copy` scheme (not the old agent-only
    // `_copy1`) and the offset lands in a POST-HOC setParam rather than baked into
    // addNode.params (the shared builder copies params verbatim). box sits at
    // [0,0,0]; offset [2,0,0] → the offset setParam value is [2,0,0].
    const state = buildScene();
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['box'], offset: [2, 0, 0] },
      state,
      'dup',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const addNode = result.ops.find((o) => o.type === 'addNode');
      const connect = result.ops.find((o) => o.type === 'connect');
      expect(addNode).toBeDefined();
      expect(connect).toBeDefined();
      if (addNode && addNode.type === 'addNode') {
        expect(addNode.nodeId).toBe('box_copy');
        // params copied verbatim — position is still the source's until offset.
        const params = addNode.params as { position: [number, number, number] };
        expect(params.position).toEqual([0, 0, 0]);
      }
      // The offset is applied as a setParam on the new root's position.
      const offsetOp = result.ops.find(
        (o) => o.type === 'setParam' && o.nodeId === 'box_copy' && o.paramPath === 'position',
      );
      expect(offsetOp).toBeDefined();
      if (offsetOp && offsetOp.type === 'setParam') {
        expect(offsetOp.value).toEqual([2, 0, 0]);
      }
    }
  });

  it('chained duplication: the clone of a clone is a wired sibling (unified _copy suffix)', () => {
    // #437 — after delegating to the shared builder, the agent inherits the
    // outliner's Blender Shift+D id scheme: box → box_copy → box_copy_copy.
    // (The old agent-only stripping to box_copy1/box_copy2 is gone. This is the node ID;
    // a NAMED node's copy is named with Blender's `.001` numbering since #1561.)
    //
    // The chained node MUST be wired into the scene first — an unparented node
    // has no consumer, so buildDuplicateNodesOps returns null and there is nothing
    // to assert. The prior version of this test skipped its assertion silently
    // because it never wired box_copy1 (H180: a test that asserts nothing).
    let state = buildScene();
    // First duplication: box → box_copy, folded into state so the clone is real
    // and wired (buildDuplicateNodesOps sibling-connects it under scene.children).
    const first = validatePlan(
      duplicateMutator,
      { targetSelectors: ['box'], offset: [1, 0, 0] },
      state,
      'dup once',
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    for (const op of first.ops) state = applyOp(state, op).next;
    expect(state.nodes['box_copy']).toBeDefined();

    // Second duplication of the clone.
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['box_copy'], offset: [1, 0, 0] },
      state,
      'dup again',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const addNode = result.ops.find((o) => o.type === 'addNode');
    expect(addNode).toBeDefined();
    if (addNode && addNode.type === 'addNode') {
      expect(addNode.nodeId).toBe('box_copy_copy');
    }
  });

  // ---------------------------------------------------------------------------
  // object↔data split (#365 Phase 5a) — duplicating a split Object deep-copies
  // its linked data node (Blender Shift+D). Cloning ONLY the Object leaves the
  // clone's `data` unwired → an empty render; the two must be independent.
  // ---------------------------------------------------------------------------
  it('deep-copies a split Object: the clone gets its OWN, independent BoxData', () => {
    const state = buildSplitObjectScene();
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['obj'], offset: [2, 0, 0] },
      state,
      'dup split',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Two addNodes: the Object clone AND a fresh BoxData clone (not just the Object).
    const addNodes = result.ops.filter((o) => o.type === 'addNode');
    expect(addNodes).toHaveLength(2);
    const objClone = addNodes.find((o) => o.type === 'addNode' && o.nodeType === 'Object');
    const dataClone = addNodes.find((o) => o.type === 'addNode' && o.nodeType === 'BoxData');
    if (objClone?.type !== 'addNode' || dataClone?.type !== 'addNode') {
      throw new Error('expected an Object clone and a BoxData clone');
    }
    // The clone's data node is a FRESH id — not the source's 'data' node.
    expect(dataClone.nodeId).not.toBe('data');
    // Deep-copied params: same content, distinct object.
    expect(dataClone.params).toEqual(state.nodes['data'].params);

    // clone.data → the FRESH BoxData (the whole point — not a shared fan-out).
    const dataWire = result.ops.find(
      (o) => o.type === 'connect' && o.to.node === objClone.nodeId && o.to.socket === 'data',
    );
    if (dataWire?.type !== 'connect') throw new Error('expected a clone.data connect');
    expect(dataWire.from.node).toBe(dataClone.nodeId);

    // Independence, applied end-to-end: recolour the CLONE's data; the source stands.
    let s = state;
    for (const op of result.ops) s = applyOp(s, op).next;
    s = applyOp(s, {
      type: 'setParam',
      nodeId: dataClone.nodeId,
      paramPath: 'material.base.color',
      value: '#00ff00',
    }).next;
    const sourceData = s.nodes['data'].params as { material: { base: { color: string } } };
    const cloneData = s.nodes[dataClone.nodeId].params as {
      material: { base: { color: string } };
    };
    expect(cloneData.material.base.color).toBe('#00ff00');
    expect(sourceData.material.base.color).toBe('#ff0000'); // untouched — fully independent
  });

  // ---------------------------------------------------------------------------
  // Emission order — issue #19.
  //
  // The mutator emits `addNode(clone)` before every `connect` whose `from`
  // references that clone. The validator does NOT enforce this property:
  // `opTargetNodeId` on a connect returns `op.to.node` (the consumer), so a
  // connect referencing a missing `from.node` is invisible to gate 1
  // (node_existence) and gate 3 (closure_preservation). The actual safety
  // net lives one layer down: `applyConnect` (src/core/dag/ops.ts:165) calls
  // `getNode(state, op.from.node)` and throws OpError if the from-node
  // doesn't exist — but that only fires at dispatch time, after the plan has
  // been accepted as a valid Mutator output.
  //
  // So the mutator's emission order IS the contract. These tests pin it.
  // ---------------------------------------------------------------------------
  describe('emission order — #19 (addNode before connect-from-clone)', () => {
    it('emits addNode for the clone before any connect referencing the clone id', () => {
      const state = buildScene();
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box'], offset: [2, 0, 0] },
        state,
        'dup',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const addNodeIdx = result.ops.findIndex((o) => o.type === 'addNode');
      const cloneId = (result.ops[addNodeIdx] as { type: 'addNode'; nodeId: string }).nodeId;
      expect(cloneId).toBe('box_copy');

      // Every connect whose `from.node` is the clone must appear AFTER
      // the addNode. Asserting on each connect (not just the first) so a
      // multi-consumer fanout regression — where one connect slides
      // before the addNode — is caught.
      const cloneConnects = result.ops
        .map((op, i) => ({ op, i }))
        .filter(({ op }) => op.type === 'connect' && op.from.node === cloneId);

      expect(cloneConnects.length).toBeGreaterThan(0);
      for (const { i } of cloneConnects) {
        expect(i).toBeGreaterThan(addNodeIdx);
      }
    });

    it('multi-target duplicate: each clone gets its addNode before its connects', () => {
      // Two targets at once — the loop in duplicateMutator.build() emits
      // (addNode_A, connects_A…, addNode_B, connects_B…). A regression
      // that broke this per-target ordering (e.g. a pre-pass that
      // collected all addNodes after all connects) would fire here.
      const state = buildScene();
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box', 'sphere'], offset: [2, 0, 0] },
        state,
        'dup two',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const addNodes = result.ops
        .map((op, i) => ({ op, i }))
        .filter(({ op }) => op.type === 'addNode');
      // 2 targets × 2 halves — each clone brings its data node with it.
      expect(addNodes).toHaveLength(4);

      for (const { op, i: addIdx } of addNodes) {
        const cloneId = (op as { type: 'addNode'; nodeId: string }).nodeId;
        const connects = result.ops
          .map((o, i) => ({ o, i }))
          .filter(({ o }) => o.type === 'connect' && o.from.node === cloneId);
        expect(connects.length).toBeGreaterThan(0);
        for (const { i: cIdx } of connects) {
          expect(cIdx).toBeGreaterThan(addIdx);
        }
      }
    });

    it('safety net: applying a reordered plan throws at applyConnect (validator does not catch it)', () => {
      // The validator accepts a reordered plan (see block comment above)
      // — the failure surfaces at the Op layer. This test pins that
      // safety net: if a future Mutator-author bug or refactor swaps
      // emission order, dispatch fails loudly rather than silently
      // producing a connect-to-nothing in the DAG.
      const state = buildScene();
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box'], offset: [2, 0, 0] },
        state,
        'dup',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const addIdx = result.ops.findIndex((o) => o.type === 'addNode');
      const firstConnectIdx = result.ops.findIndex(
        (o) =>
          o.type === 'connect' &&
          o.from.node === (result.ops[addIdx] as { type: 'addNode'; nodeId: string }).nodeId,
      );
      expect(firstConnectIdx).toBeGreaterThan(-1);

      // Swap the addNode and the first clone-from connect.
      const reordered = [...result.ops];
      [reordered[addIdx], reordered[firstConnectIdx]] = [
        reordered[firstConnectIdx],
        reordered[addIdx],
      ];

      let next = state;
      expect(() => {
        for (const op of reordered) {
          next = applyOp(next, op).next;
        }
      }).toThrow(/box_copy/);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // #437 — the delegation payoff. The agent used to be a SECOND, channels-blind
  // duplicate authority: it declared `lossy: animation` and shared the source's
  // channels outright (the copy's keyframes moved the ORIGINAL), never recursed
  // into a Group's children, and ignored constraints / drivers / strips. Now it
  // delegates to buildDuplicateNodesOps — the outliner's builder, taught by
  // #433/#434 to clone the whole id-reference universe. These tests pin the
  // reconciliations the delegation crosses at the AGENT boundary; the deep
  // per-family id-ref correctness is the shared builder's own tests
  // (sceneNodeActions.test.ts).
  // ───────────────────────────────────────────────────────────────────────────
  describe('#437 — delegates to the shared builder (animation cloned, not shared)', () => {
    function animatedScene(): DagState {
      // box @ [0,0,0] wired into scene.children, with a free-floating channel
      // targeting it. Schema-valid (built via applyOp), so the produced ops can be
      // folded back through the REAL op layer — a fake fixture would skip schema.
      let s = buildScene();
      s = applyOp(s, {
        type: 'addNode',
        nodeId: 'ch',
        nodeType: 'KeyframeChannelVec3',
        params: {
          target: 'box',
          paramPath: 'position',
          keyframes: [{ time: 0, value: [0, 0, 0], easing: 'linear' }],
        },
      }).next;
      return s;
    }

    it('the channel clone re-points at the duplicate (was shared → moved the original)', () => {
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box'], offset: [1, 0, 0] },
        animatedScene(),
        'dup animated',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const chClone = result.ops.find(
        (o) => o.type === 'addNode' && o.nodeType === 'KeyframeChannelVec3',
      ) as { nodeId: string; params: { target: string } } | undefined;
      expect(chClone).toBeDefined();
      expect(chClone!.params.target).toBe('box_copy'); // subject ref follows to the clone
      expect(chClone!.nodeId).not.toBe('ch'); // fresh id, not the source channel
    });

    it('folds through applyOp into TWO independent channels (source keeps its own)', () => {
      const state = animatedScene();
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box'], offset: [1, 0, 0] },
        state,
        'dup animated',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // Real op layer, not a fake fixture — a schema violation would throw here.
      let s = state;
      for (const op of result.ops) s = applyOp(s, op).next;
      const channels = Object.values(s.nodes).filter((n) => n.type === 'KeyframeChannelVec3');
      expect(channels).toHaveLength(2); // was 1 shared channel before #437
      const targets = channels.map((c) => (c.params as { target: string }).target).sort();
      expect(targets).toEqual(['box', 'box_copy']);
      // The source channel still targets the ORIGINAL — the copy did not steal it.
      expect((s.nodes.ch.params as { target: string }).target).toBe('box');
    });

    it('closure follows id-ref: a Track setParam on an EXISTING node is accepted', () => {
      // The load-bearing proof for the closure reconciliation. Cloning a strip is a
      // fresh addNode (gate 3 accepts it regardless), but appending that clone to its
      // Track is a setParam on an EXISTING node — accepted only if the Track is in
      // closure, which needs 'id-ref' in buildClosureSpec. Drop 'id-ref' and gate 3
      // rejects this op → result.ok === false. (Hand-authored state: validatePlan is
      // pure over state structure; this test observes the gate, not the op layer.)
      const state = {
        nodes: {
          scene: {
            id: 'scene',
            type: 'Scene',
            params: {},
            inputs: { children: [{ node: 'box', socket: 'out' }] },
          },
          box: {
            id: 'box',
            type: 'Object',
            params: { position: [0, 0, 0] },
            inputs: {},
          },
          strip: {
            id: 'strip',
            type: 'Strip',
            params: { target: 'box', action: 'act', start: 7 },
            inputs: {},
          },
          trk: { id: 'trk', type: 'Track', params: { strips: ['strip'], order: 0 }, inputs: {} },
          act: { id: 'act', type: 'Action', params: { channels: [] }, inputs: {} },
        },
        outputs: { scene: { node: 'scene' } },
      } as unknown as DagState;
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['box'], offset: [1, 0, 0] },
        state,
        'dup strip',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const setStrips = result.ops.find(
        (o) => o.type === 'setParam' && o.nodeId === 'trk' && o.paramPath === 'strips',
      ) as { value: string[] } | undefined;
      expect(setStrips).toBeDefined();
      // original strip kept, clone appended.
      expect(setStrips!.value[0]).toBe('strip');
      expect(setStrips!.value).toHaveLength(2);
    });

    it('contract: animation moved from lossy to preserves', () => {
      expect(duplicateMutator.contract.preserves).toContain('animation');
      expect(duplicateMutator.contract.lossy ?? []).toHaveLength(0);
    });
  });

  // #1561 — the agent's duplicate is the shared builder with every target in ONE call.
  const twoCubes = (): DagState => {
    let s = buildDefaultDagState();
    for (const op of [
      {
        type: 'addNode',
        nodeId: 'b_data',
        nodeType: 'BoxData',
        params: structuredClone(buildDefaultDagState().nodes.n_box_data.params),
      },
      { type: 'addNode', nodeId: 'B', nodeType: 'Object', params: { position: [3, 0, 0] } },
      {
        type: 'connect',
        from: { node: 'b_data', socket: 'out' },
        to: { node: 'B', socket: 'data' },
      },
      {
        type: 'connect',
        from: { node: 'B', socket: 'out' },
        to: { node: 'n_scene', socket: 'children' },
      },
      {
        type: 'addNode',
        nodeId: 'aim',
        nodeType: 'TrackTo',
        params: { target: 'n_box', aimNode: 'B' },
      },
    ] as Op[])
      s = applyOp(s, op).next;
    return s;
  };

  it('#1561 two targets in one plan: a constraint between them points at the copies', () => {
    const state = twoCubes();
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['n_box', 'B'], offset: [0, 2, 0] },
      state,
      'dup pair',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    let s = state;
    for (const op of result.ops) s = applyOp(s, op).next;
    expect(s.nodes.aim_copy.params).toMatchObject({ target: 'n_box_copy', aimNode: 'B_copy' });
    expect(s.nodes.aim.params).toMatchObject({ target: 'n_box', aimNode: 'B' });
    // Each copied root is offset from its own original.
    expect((s.nodes.B_copy.params as { position: number[] }).position).toEqual([3, 2, 0]);
  });

  it('#1561 linked: the copy reads its original’s data; CONTROL: without it the data is copied', () => {
    const state = buildDefaultDagState();
    const run = (linked: boolean) => {
      const result = validatePlan(
        duplicateMutator,
        { targetSelectors: ['n_box'], offset: [1, 0, 0], linked },
        state,
        'dup',
      );
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.ops.reduce((acc, op) => applyOp(acc, op).next, state);
    };
    expect(run(true).nodes.n_box_copy.inputs.data).toEqual({ node: 'n_box_data', socket: 'out' });
    expect(run(true).nodes.n_box_data_copy).toBeUndefined();
    expect(run(false).nodes.n_box_copy.inputs.data).toEqual({
      node: 'n_box_data_copy',
      socket: 'out',
    });
  });

  it('#1561 a sprung cube duplicates through the agent: the copied Solver is in scope', () => {
    const state = sprungScene();
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['n_box'], offset: [1, 0, 0] },
      state,
      'dup',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const s = result.ops.reduce((acc, op) => applyOp(acc, op).next, state);
    expect(s.nodes.sp_solver_copy).toBeDefined();
    expect(s.nodes.sp_driver_copy.inputs.in).toEqual({ node: 'sp_solver_copy', socket: 'outVec' });
  });

  it('multi-target: duplicating the same node twice mints distinct ids (threaded id-space)', () => {
    // #437 reconcile #2 — the shared builder mints _copy ids from state.nodes alone,
    // so two back-to-back calls in one build() would both pick `box_copy` and collide
    // at applyOp ("node already exists"). A shared `reserved` set threads the id-space
    // across the loop. Falsify by dropping the `reserved` arg → both mint box_copy →
    // the fold throws.
    const state = buildScene();
    const result = validatePlan(
      duplicateMutator,
      { targetSelectors: ['box', 'box'], offset: [1, 0, 0] },
      state,
      'dup twice',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const cloneIds = result.ops
      .filter((o) => o.type === 'addNode')
      .map((o) => (o as { nodeId: string }).nodeId);
    // Four ids, not two: duplicating a split cube clones BOTH halves, so the shared
    // `reserved` set has to thread across the data ids as well as the Object ids. On the
    // fused fixture this case only ever exercised two.
    expect(cloneIds).toEqual(['box_copy', 'box_data_copy', 'box_copy2', 'box_data_copy2']);
    expect(new Set(cloneIds).size).toBe(cloneIds.length); // no collision
    // A collision would throw at the second addNode.
    let s = state;
    expect(() => {
      for (const op of result.ops) s = applyOp(s, op).next;
    }).not.toThrow();
  });
});

describe('deleteNode mutator', () => {
  // scene → G (moved) → box. The agent gets what the outliner gets: Delete Hierarchy, and word of a
  // keyed child a plain delete moved.
  const groupOverBox = (keyed: boolean): DagState => {
    const ops: Op[] = [
      { type: 'addNode', nodeId: 'G', nodeType: 'Group', params: {} },
      { type: 'setParam', nodeId: 'G', paramPath: 'position', value: [3, 0, 0] },
      {
        type: 'connect',
        from: { node: 'G', socket: 'out' },
        to: { node: 'n_scene', socket: 'children' },
      },
      // #1823 — the box hangs from G and stays in the scene's own list: parenting is not
      // membership.
      {
        type: 'connect',
        from: { node: 'G', socket: 'world' },
        to: { node: 'n_box', socket: 'parent' },
      },
    ];
    if (keyed)
      ops.push({
        type: 'addNode',
        nodeId: 'ch',
        nodeType: 'KeyframeChannelVec3',
        params: {
          target: 'n_box',
          paramPath: 'position',
          keyframes: [{ time: 0, value: [0, 2, 0], easing: 'linear' }],
        },
      });
    return ops.reduce((acc, op) => applyOp(acc, op).next, buildDefaultDagState());
  };
  const removed = (ops: readonly Op[]) =>
    ops.flatMap((o) => (o.type === 'removeNode' ? [o.nodeId] : []));
  const validated = (state: DagState, hierarchy?: boolean) => {
    const result = validatePlan(
      deleteNodeMutator,
      { targetSelectors: ['G'], hierarchy },
      state,
      'd',
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };

  it('hierarchy takes what is below the target; without it the child is handed up', () => {
    const state = groupOverBox(false);
    const all = removed(validated(state, true).ops);
    // The Object, and its data with it.
    expect(all).toEqual(expect.arrayContaining(['G', 'n_box']));
    expect(all.length).toBeGreaterThan(2);
    const one = validated(state);
    expect(removed(one.ops)).toEqual(['G']);
    // Kept in place: the group's offset went into the cube's own position.
    expect(one.ops.some((o) => o.type === 'setParam' && o.nodeId === 'n_box')).toBe(true);
  });

  // #1863 — the agent can ask for what Alt+Delete does (#1861): the child keeps its own values.
  it('children "values" keeps the child\'s own values and hangs it from the deleted parent\'s parent', () => {
    const state = groupOverBox(false);
    const run = (children?: 'place' | 'values') => {
      const result = validatePlan(
        deleteNodeMutator,
        { targetSelectors: ['G'], children },
        state,
        'd',
      );
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.ops.reduce((acc, op) => applyOp(acc, op).next, state);
    };
    const own = (s: DagState) => (s.nodes.n_box.params as { position: number[] }).position;
    const values = run('values');
    expect(values.nodes.G).toBeUndefined();
    expect(own(values)).toEqual(own(state));
    expect((values.nodes.n_box.inputs as { parent?: unknown }).parent).toBeUndefined();
    // The control: the default, and 'place' named, keep it where it was drawn, so its own
    // position takes on the group's offset.
    expect(own(run())).toEqual([own(state)[0] + 3, own(state)[1], own(state)[2]]);
    expect(own(run('place'))).toEqual(own(run()));
  });

  it('children "values" leaves a keyed child where its keys put it, so nothing is reported moved', () => {
    const result = validatePlan(
      deleteNodeMutator,
      { targetSelectors: ['G'], children: 'values' },
      groupOverBox(true),
      'd',
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.warnings.join()).not.toMatch(/Delete moved/);
  });

  it('children takes only "place" or "values"', () => {
    expect(
      deleteNodeMutator.spec.safeParse({ targetSelectors: ['G'], children: 'keep' }).success,
    ).toBe(false);
  });

  it('a keyed child moved by the delete is in the warnings; a plain one is not', () => {
    expect(validated(groupOverBox(true)).warnings.join()).toMatch(/Delete moved .*\(animated\)/);
    expect(validated(groupOverBox(false)).warnings.join()).not.toMatch(/Delete moved/);
  });

  it('emits disconnect for each consumer, then removeNode', () => {
    const state = buildScene();
    const result = validatePlan(deleteNodeMutator, { targetSelectors: ['box'] }, state, 'del');
    expect(result.ok).toBe(true);
    if (result.ok) {
      const disconnects = result.ops.filter((o) => o.type === 'disconnect');
      const removes = result.ops.filter((o) => o.type === 'removeNode');
      expect(disconnects.length).toBeGreaterThan(0);
      // Two removals: deleting a split cube takes the Object AND the BoxData it posed.
      // Leaving the data half behind would orphan it in the graph.
      expect(removes).toHaveLength(2);
      // disconnect must come before removeNode (order matters for the Op layer)
      const lastDisIdx = result.ops.findLastIndex((o) => o.type === 'disconnect');
      const removeIdx = result.ops.findIndex((o) => o.type === 'removeNode');
      expect(removeIdx).toBeGreaterThan(lastDisIdx);
    }
  });

  // #424 — the agent path used to be a SECOND implementation of delete that swept
  // nothing, so asking the agent to delete a cube left its channel behind while
  // deleting the same cube in the outliner was clean. It now delegates to the one
  // shared builder. This asserts the sweep survives the five gates: the swept channel
  // is edge-less, so without the 'id-ref' closure kind gate 3 rejects the mutator's
  // OWN ops as out-of-scope.
  it('sweeps an edge-less channel with its target, and the plan still validates', () => {
    const state = buildScene();
    (state.nodes as Record<string, unknown>).chSweep = {
      id: 'chSweep',
      type: 'KeyframeChannelVec3',
      version: 1,
      params: { target: 'box', paramPath: 'position', keyframes: [] },
      inputs: {},
    };
    const result = validatePlan(deleteNodeMutator, { targetSelectors: ['box'] }, state, 'del');
    expect(result.ok).toBe(true);
    if (result.ok) {
      const removed = result.ops
        .filter((o) => o.type === 'removeNode')
        .map((o) => (o as { nodeId: string }).nodeId);
      expect(removed).toContain('box');
      expect(removed).toContain('chSweep');
    }
  });

  it('refuses to delete an output anchor', () => {
    const state = buildScene();
    const result = validatePlan(
      deleteNodeMutator,
      { targetSelectors: ['scene'] },
      state,
      'del scene',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.gate).toBe(4);
      expect(result.reason).toMatch(/output/);
    }
  });

  it('#432 deleting a WRAPPER via the agent splices the subject out — gate 3 accepts', () => {
    // The agent delegates to buildDeleteNodesOps, which now emits a splice `connect`
    // reconnecting the wrapped mesh to the modifier's consumer. That connect's
    // subject (`from.node`) is reached via `target`, which is NOT in the deleteNode
    // closure — but gate 3 (closure_preservation) validates a connect by its
    // `to.node` (the consumer, in closure via 'parent'), so the plan is accepted.
    // Without the splice the mesh would strand; a rejected plan would mean the agent
    // can't delete a modifier at all. Both failure modes are pinned here.
    const seeded = buildSplitScene();
    let state = seeded.state;
    const add = buildAddModifierOps(state, seeded.dataId, 'ArrayModifier', {
      count: 2,
      offset: [1, 0, 0],
    });
    expect(add).not.toBeNull();
    state = add!.ops.reduce((s, op) => applyOp(s, op).next, state);
    // data → modifier → object → scene. Delete the modifier through the agent mutator.
    const result = validatePlan(
      deleteNodeMutator,
      { targetSelectors: [add!.modifierId] },
      state,
      'del mod',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Fold the accepted plan and confirm the data feeds the Object directly again.
    let s = state;
    for (const op of result.ops) s = applyOp(s, op).next;
    expect(s.nodes[add!.modifierId]).toBeUndefined();
    expect(s.nodes.box).toBeDefined();
    // #415 — THE ASSERTION HAD TO MOVE OR IT WOULD HAVE GONE VACUOUS. It read
    // `findConsumer(s, 'box')?.socket === 'children'`, which proved the splice while the
    // modifier stood between the box and the scene. Post-flip the Object feeds the scene
    // whether or not the splice happened, so that check passes with the splice deleted.
    // What actually has to be re-joined is the DATA lane. → [[H218]]
    expect(findConsumer(s, seeded.dataId)).toEqual({ node: 'box', socket: 'data' });
  });

  it('#1988 deleting a POSE LAYER via the agent splices it out: the pose wire rejoins, gate 3 accepts', () => {
    // A PoseLayer is a newly-selectable wrapper (#1927/#1988) sitting on the `pose` spine — not
    // the `target`/data spine the modifier case above covers. It satisfies isTargetWrapperNode the
    // same way every wrapper does (a declared stack socket + an `out` output), so the ONE shared
    // delete the agent delegates to must splice it out and rejoin the layer below to the skeleton.
    // Without the splice the lower layer's `pose` input strands (`undefined`); a rejected plan would
    // mean the agent can't delete a pose layer at all. Both failure modes red here. The guard
    // exists because a shape/stack walk can silently stop at a newly-added node species.
    let s = buildDefaultDagState();
    const add = (op: Op) => {
      s = applyOp(s, op).next;
    };
    for (const op of skinBindSceneOps('n_scene')) add(op);
    const layer = (id: string): Op => ({
      type: 'addNode',
      nodeId: id,
      nodeType: 'PoseLayer',
      params: { members: [{ bone: 'Bone', rotationMode: 'XYZ', rotation: [0, 0, 10] }] },
    });
    // The armature's pose stack: sb_skel.pose (the rest pose) → L1 → L2 → sb_arm.pose.
    add(layer('L1'));
    add({
      type: 'connect',
      from: { node: BIND.skeleton, socket: 'pose' },
      to: { node: 'L1', socket: 'pose' },
    });
    add(layer('L2'));
    add({
      type: 'connect',
      from: { node: 'L1', socket: 'out' },
      to: { node: 'L2', socket: 'pose' },
    });
    add({
      type: 'connect',
      from: { node: 'L2', socket: 'out' },
      to: { node: BIND.armature, socket: 'pose' },
    });
    // Delete the MIDDLE layer through the agent mutator.
    const result = validatePlan(
      deleteNodeMutator,
      { targetSelectors: ['L1'] },
      s,
      'del pose layer',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    let after = s;
    for (const op of result.ops) after = applyOp(after, op).next;
    expect(after.nodes.L1).toBeUndefined();
    // The splice: L2 rejoins the skeleton rest pose it read L1's pose from; the armature still reads L2.
    expect(after.nodes.L2.inputs.pose).toEqual({ node: BIND.skeleton, socket: 'pose' });
    expect(after.nodes[BIND.armature].inputs.pose).toEqual({ node: 'L2', socket: 'out' });
  });

  // #1560 — the shared delete now crosses from a reference to a wire to a sub-network in one
  // go, and no single edge kind did: the driver is reached from the cube by id-ref, the Solver
  // from the driver by a wire. Without the 'owned' kind gate 3 rejected the mutator's own ops.

  it('#1560 a sprung cube deletes through the agent: its driver, Solver and sub-network are in scope', () => {
    const state = sprungScene();
    const result = validatePlan(deleteNodeMutator, { targetSelectors: ['n_box'] }, state, 'del');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    let s = state;
    for (const op of result.ops) s = applyOp(s, op).next;
    const left = Object.keys(s.nodes).filter(
      (id) => id.startsWith('sp_') || id.startsWith('n_box'),
    );
    expect(left).toEqual([]);
    expect(s.nodes.ctl).toBeDefined();
  });

  it('#1560 CONTROL: the scope reaches what a delete can take and not an unrelated object', () => {
    const closure = expandClosure(
      deleteNodeMutator.buildClosureSpec({ targetSelectors: ['n_box'] }),
      sprungScene(),
    );
    expect(closure.nodes.has('sp_solver')).toBe(true);
    expect(closure.nodes.has('sp_e')).toBe(true);
    expect(closure.nodes.has('n_light')).toBe(false);
    expect(closure.nodes.has('n_light_data')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Five-gate validator
// ---------------------------------------------------------------------------

describe('validatePlan — five gates', () => {
  it('gate 1: rejects ops referencing non-existent nodes', () => {
    const state = buildScene();
    const fakeMutator = {
      ...rotateMutator,
      // Forge a mutator that references a missing id.
      build: () => [
        { type: 'setParam' as const, nodeId: 'ghost', paramPath: 'rotation', value: [0, 0, 0] },
      ],
      buildClosureSpec: () => ({ rootSelectors: ['box'], followedEdges: ['parent' as const] }),
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(1);
  });

  it('gate 2: rejects setParam values that fail paramSchema', () => {
    const state = buildScene();
    const fakeMutator = {
      ...rotateMutator,
      build: () => [
        // size must be positive — this should fail paramSchema. Aimed at the BoxData, which
        // is where `size` and therefore its schema live; aimed at the Object there is no
        // `size` param to have a schema, so gate 2 has nothing to check and the plan passes.
        {
          type: 'setParam' as const,
          nodeId: dataIdFor('box'),
          paramPath: 'size',
          value: [-1, -1, -1],
        },
      ],
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(2);
  });

  it('gate 3: rejects ops that target a node outside the closure', () => {
    const state = buildScene();
    const fakeMutator = {
      ...rotateMutator,
      // Closure roots = ['box']; build emits an op against 'sibling'.
      build: () => [
        { type: 'setParam' as const, nodeId: 'sibling', paramPath: 'rotation', value: [45, 0, 0] },
      ],
      buildClosureSpec: () => ({ rootSelectors: ['box'], followedEdges: ['parent' as const] }),
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(3);
  });

  it('gate 4: required node type missing inside closure → reject', () => {
    const state = buildScene();
    const fakeMutator = {
      ...rotateMutator,
      contract: { ...rotateMutator.contract, requiredNodeTypes: ['Navmesh'] },
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.gate).toBe(4);
      expect(result.reason).toMatch(/Navmesh/);
    }
  });

  it('gate 5: exception inside build() is caught and returned as gate 5', () => {
    const state = buildScene();
    const fakeMutator = {
      ...rotateMutator,
      build: () => {
        throw new Error('boom');
      },
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.gate).toBe(5);
      expect(result.label).toBe('build_exception');
      expect(result.reason).toMatch(/boom/);
    }
  });

  it('gate 1 contract_edges: rejects when buildClosureSpec drops a required edge', () => {
    const state = buildScene();
    // Forge a Mutator whose contract requires 'parent' but whose
    // buildClosureSpec returns no edges — that's a contract violation
    // the LLM cannot cause (Mutators are statically defined) but the
    // gate guards against drift between contract and spec.
    const fakeMutator = {
      ...rotateMutator,
      contract: {
        ...rotateMutator.contract,
        requiredEdges: ['parent' as const, 'children' as const],
      },
      buildClosureSpec: () => ({
        rootSelectors: ['box'],
        followedEdges: ['parent' as const], // missing 'children'
      }),
    };
    const result = validatePlan(
      fakeMutator,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.gate).toBe(1);
      expect(result.label).toBe('contract_edges');
      expect(result.reason).toMatch(/children/);
    }
  });

  it('rejection labels disambiguate the two gate-4 paths', () => {
    const state = buildScene();
    // contract_scope path: requiredNodeTypes missing in closure.
    const missingType = {
      ...rotateMutator,
      contract: { ...rotateMutator.contract, requiredNodeTypes: ['Navmesh'] },
    };
    const a = validatePlan(
      missingType,
      { targetSelectors: ['box'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.gate).toBe(4);
      expect(a.label).toBe('contract_scope');
    }

    // precondition path: scene has no rotation param.
    const b = validatePlan(
      rotateMutator,
      { targetSelectors: ['scene'], axis: 'x', deltaDeg: 0 },
      state,
      'forge',
    );
    expect(b.ok).toBe(false);
    if (!b.ok) {
      expect(b.gate).toBe(4);
      expect(b.label).toBe('precondition');
    }
  });
});

// ---------------------------------------------------------------------------
// Tools (agent.listMutators + agent.proposePlan)
// ---------------------------------------------------------------------------

describe('agent.listMutators tool', () => {
  it('returns metadata for every registered mutator', () => {
    registerAllMutators();
    const r = listMutatorsTool.handler({}, { dagState: emptyDagState() });
    expect(r.ops).toEqual([]);
    const parsed = JSON.parse(r.text!) as { mutators: { name: string }[] };
    // 29 → 28 at #889 slice 3 — `bakeClipOntoRig` was deleted rather than left
    // emitting nothing. A registered mutator that validates, reports success and
    // changes nothing is a capability the model can reach and cannot use, and the
    // agent surface is the one place that lie would never surface as a red.
    // 28 → 29 at #993 — `animate.poseBone`, for the mirror-image reason: a node type
    // the agent surface could not reach at all.
    // 30 → 31 at #1242 — `animate.setPoseMemberMode`.
    // 31 → 32 at #1201 — `animate.renameBone`.
    // 32 → 33 at #1215 — `animate.bakePose`.
    // 33 → 32 at #1053 — `timeline.bakeGltfChannel` retired with the clone road.
    // 32 → 34 at #353 — `constrain` + `unconstrain`.
    // 34 → 35 at #1445 — `setHidden`.
    // 35 → 36 at #1339 — `rig.editSkeleton`.
    // 36 → 37 at #1510 — `rig.addIk`.
    // 37 → 38 at #1357 — `animate.wrapInRig`.
    // 38 → 39 at #1353 — `rig.bindSkin`.
    // 39 → 41 at #1557 — `graph.collapseToTemplate` + `graph.addTemplateInstance`.
    // 41 → 42 at #1550 — `setOutput`.
    // 42 → 43 at #1927 — `pose.setPoseLayerState`, a pose layer's weight / mute / solo.
    // 43 → 44 at #1927 — `pose.editPoseLayerStack`, add / delete / move a layer in the stack.
    expect(parsed.mutators).toHaveLength(44);
  });
});

describe('agent.proposePlan tool', () => {
  it('routes a valid spec through five gates and returns ops', () => {
    registerAllMutators();
    const state = buildScene();
    const r = proposePlanTool.handler(
      {
        mutator: 'mutator.rotate',
        intent: 'rotate box 45° X',
        spec: { targetSelectors: ['box'], axis: 'x', deltaDeg: 45 },
      },
      { dagState: state },
    );
    expect(r.ops.length).toBeGreaterThan(0);
    const parsed = JSON.parse(r.text!) as { ok: boolean; closureRoots: string[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.closureRoots).toEqual(['box']);
  });

  it('returns structured rejection (ops:[]) on gate failure', () => {
    registerAllMutators();
    const state = buildScene();
    const r = proposePlanTool.handler(
      {
        mutator: 'mutator.rotate',
        intent: 'rotate scene',
        spec: { targetSelectors: ['scene'], axis: 'x', deltaDeg: 45 }, // scene has no rotation
      },
      { dagState: state },
    );
    expect(r.ops).toEqual([]);
    const parsed = JSON.parse(r.text!) as { ok: boolean; gate: number };
    expect(parsed.ok).toBe(false);
    expect(parsed.gate).toBe(4);
  });

  it('returns gate-1 rejection for unknown mutator names', () => {
    registerAllMutators();
    const state = buildScene();
    const r = proposePlanTool.handler(
      { mutator: 'mutator.nonexistent', intent: 'x', spec: {} },
      { dagState: state },
    );
    expect(r.ops).toEqual([]);
    const parsed = JSON.parse(r.text!) as { ok: boolean; gate: number };
    expect(parsed.ok).toBe(false);
    expect(parsed.gate).toBe(1);
  });

  it('returns gate-2 rejection for malformed spec', () => {
    registerAllMutators();
    const state = buildScene();
    const r = proposePlanTool.handler(
      {
        mutator: 'mutator.rotate',
        intent: 'x',
        spec: { axis: 'x', deltaDeg: 45 }, // missing targetSelectors
      },
      { dagState: state },
    );
    expect(r.ops).toEqual([]);
    const parsed = JSON.parse(r.text!) as { ok: boolean; gate: number };
    expect(parsed.ok).toBe(false);
    expect(parsed.gate).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// P3 Wave B — animation Mutators (issue #34)
// ---------------------------------------------------------------------------

import {
  addChannelMutator,
  keyframeMutator,
  simplifyChannelMutator,
  removeKeyframesMutator,
  shotCreateMutator,
} from './index';
import { applyOp } from '../../core/dag';

function buildSceneWithTime() {
  let s = buildScene();
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'time',
    nodeType: 'TimeSource',
    params: {},
  }).next;
  return s;
}

describe('mutator.timeline.addChannel (free-floating, V57)', () => {
  it('creates ONE free-floating KeyframeChannel — no layer, no connect', () => {
    const state = buildSceneWithTime();
    const r = validatePlan(
      addChannelMutator,
      {
        target: 'box',
        paramPath: 'position',
        valueType: 'vec3',
        channelId: 'box_pos_channel',
        initialKeyframe: { time: 0, value: [0, 0, 0], easing: 'cubic' },
      },
      state,
      'add channel',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Exactly ONE op: the channel addNode. No connect (free-floating — reached
    // by the resolver's target scan, never an `animation` edge).
    expect(r.ops).toHaveLength(1);
    const op = r.ops[0];
    expect(op.type).toBe('addNode');
    if (op.type === 'addNode') {
      expect(op.nodeType).toBe('KeyframeChannelVec3');
      expect(op.nodeId).toBe('box_pos_channel');
      expect((op.params as { target: string }).target).toBe('box');
      expect((op.params as { paramPath: string }).paramPath).toBe('position');
    }
    expect(r.ops.filter((o) => o.type === 'connect')).toHaveLength(0);
  });

  it('derives a deterministic channelId matching dispatchDirectFirstKey when omitted', () => {
    const state = buildSceneWithTime();
    const r = validatePlan(
      addChannelMutator,
      { target: 'box', paramPath: 'material.base.color', valueType: 'color' },
      state,
      'derive id',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.ops[0];
    // `[^a-zA-Z0-9_-]` → `_`, exactly as dispatchDirectFirstKey's safePath.
    if (op.type === 'addNode') expect(op.nodeId).toBe('box_material_base_color_channel');
  });

  // Each on a parameter the box really has: a path that names none is refused (#1552).
  it.each([
    ['number', 'KeyframeChannelNumber', 'material.base.metalness'],
    ['vec3', 'KeyframeChannelVec3', 'position'],
    ['quat', 'KeyframeChannelQuat', 'quaternion'],
    ['color', 'KeyframeChannelColor', 'material.base.color'],
  ])('valueType=%s → nodeType=%s', (valueType, nodeType, paramPath) => {
    const state = buildSceneWithTime();
    const r = validatePlan(addChannelMutator, { target: 'box', paramPath, valueType }, state, 't');
    expect(r.ok).toBe(true);
    if (r.ok && r.ops[0].type === 'addNode') expect(r.ops[0].nodeType).toBe(nodeType);
  });

  // #1552 — the authoring door refuses a path that certainly names no parameter, and only that.
  it.each(['positoin', 'nosuchleaf', 'no.such.path'])(
    'refuses "%s", a path the box does not have, and says what does animate',
    (paramPath) => {
      const r = validatePlan(
        addChannelMutator,
        { target: 'box', paramPath, valueType: 'vec3' },
        buildSceneWithTime(),
        't',
      );
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.reason).toContain(`"${paramPath}" is not a parameter of "box"`);
        expect(r.reason).toContain('can animate: position, rotation, scale');
      }
    },
  );

  it('CONTROL: still accepts a path it cannot judge (a ComfyUI input, in no schema)', () => {
    const state = applyOp(buildSceneWithTime(), {
      type: 'addNode',
      nodeId: 'wf',
      nodeType: 'ComfyUIWorkflow',
      params: {},
    }).next;
    const r = validatePlan(
      addChannelMutator,
      { target: 'wf', paramPath: 'comfy:6.text', valueType: 'number' },
      state,
      't',
    );
    expect(r.ok).toBe(true);
  });

  it('CONTROL: the raw operation still stores a channel on a missing path', () => {
    const next = applyOp(buildSceneWithTime(), {
      type: 'addNode',
      nodeId: 'raw',
      nodeType: 'KeyframeChannelVec3',
      params: { name: 'x', target: 'box', paramPath: 'positoin', keyframes: [] },
    }).next;
    expect(next.nodes.raw).toBeDefined();
  });

  it('rejects when target is not in the DAG (gate 4)', () => {
    const state = buildSceneWithTime();
    const r = validatePlan(
      addChannelMutator,
      { target: 'ghost', paramPath: 'position', valueType: 'vec3' },
      state,
      'no target',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects a mismatched initialKeyframe value shape (gate 4)', () => {
    const state = buildSceneWithTime();
    const r = validatePlan(
      addChannelMutator,
      {
        target: 'box',
        paramPath: 'p',
        valueType: 'vec3',
        initialKeyframe: { time: 0, value: 1 }, // number, not vec3
      },
      state,
      'shape mismatch',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects re-creating an existing channel (gate 4 — use keyframe instead)', () => {
    let state = buildSceneWithTime();
    state = applyOp(state, {
      type: 'addNode',
      nodeId: 'box_position_channel',
      nodeType: 'KeyframeChannelVec3',
      params: { name: 'pos', target: 'box', paramPath: 'position', keyframes: [] },
    }).next;
    const r = validatePlan(
      addChannelMutator,
      { target: 'box', paramPath: 'position', valueType: 'vec3' },
      state,
      'collision',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });
});

describe('mutator.timeline.keyframe', () => {
  function stateWithChannel() {
    let s = buildSceneWithTime();
    // v0.7 #199: a free-floating channel (no AnimationLayer wrapper) — the
    // keyframe Mutator targets it by channelId directly.
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelVec3',
      params: {
        name: 'pos',
        target: 'box',
        paramPath: 'position',
        keyframes: [{ time: 0, value: [0, 0, 0], easing: 'cubic' }],
      },
    }).next;
    return s;
  }

  it('appends a new keyframe and sorts by time', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 1, value: [10, 0, 0] },
      state,
      'kf',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(1);
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.paramPath).toBe('keyframes');
    const keyframes = op.value as Array<{ time: number }>;
    expect(keyframes).toHaveLength(2);
    expect(keyframes[0].time).toBe(0);
    expect(keyframes[1].time).toBe(1);
  });

  it('replaces the sample at the same time', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 0, value: [99, 99, 99] },
      state,
      're-key',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    const keyframes = op.value as Array<{ time: number; value: unknown }>;
    expect(keyframes).toHaveLength(1); // not 2
    expect(keyframes[0].value).toEqual([99, 99, 99]);
  });

  it('rejects when channelId is not a KeyframeChannel (gate 4)', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'box', time: 0, value: 1 },
      state,
      'wrong type',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects mismatched value shape (gate 4)', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 0.5, value: 1 }, // channel is vec3
      state,
      'shape',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  // #281 — broadened interp vocabulary at key-creation.
  it('authors a Penner easing + ease direction at creation', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 1, value: [10, 0, 0], easing: 'back', ease: 'out' },
      state,
      'eased key',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const k = (r.ops[0].value as Array<{ time: number; easing: string; ease?: string }>).find(
      (x) => x.time === 1,
    )!;
    expect(k.easing).toBe('back');
    expect(k.ease).toBe('out');
  });

  it('authors a handleType at creation', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 1, value: [10, 0, 0], easing: 'cubic', handleType: 'auto' },
      state,
      'handled key',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const k = (r.ops[0].value as Array<{ time: number; handleType?: string }>).find(
      (x) => x.time === 1,
    )!;
    expect(k.handleType).toBe('auto');
  });

  it('byte-identical for a legacy call (no ease/handle keys added)', () => {
    const state = stateWithChannel();
    const r = validatePlan(
      keyframeMutator,
      { channelId: 'ch', time: 1, value: [10, 0, 0], easing: 'linear' },
      state,
      'legacy',
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.ops[0].type !== 'setParam') return;
    const k = (r.ops[0].value as Array<Record<string, unknown>>).find((x) => x.time === 1)!;
    // No `ease` / `handleType` keys when not supplied → identical to pre-#281.
    expect(Object.keys(k).sort()).toEqual(['easing', 'time', 'value']);
  });
});

describe('mutator.shot.create', () => {
  // #1666 — a shot is cuts on the camera switch, the keys the Shots panel and the render read.
  // The product's default scene films `n_camera`; `cam2` is a second split camera.
  function twoCameras() {
    return makeSplitCamera(buildDefaultDagState(), { objectId: 'cam2', position: [10, 0, 0] })
      .state;
  }
  const run = (state: DagState, spec: object) => {
    const r = validatePlan(shotCreateMutator, spec as never, state, 's');
    expect(r.ok, r.ok ? '' : r.reason).toBe(true);
    if (!r.ok) throw new Error(r.reason);
    let s = state;
    for (const op of r.ops) s = applyOp(s, op).next;
    return s;
  };
  const onScreen = (s: DagState, ...times: number[]) =>
    times.map((t) => selectActiveCameraNode(s, t)?.id ?? null);

  it("THE PIN: an agent's shot changes which camera renders at its start", () => {
    const before = twoCameras();
    expect(onScreen(before, 2)).toEqual(['n_camera']);
    const after = run(before, { cameraId: 'cam2', startTime: 2, endTime: 4 });
    expect(onScreen(after, 1, 2, 3.9, 4, 5)).toEqual([
      'n_camera',
      'cam2',
      'cam2',
      'n_camera',
      'n_camera',
    ]);
  });

  it("it is the panel's shot: the Shots tab lists it", () => {
    const after = run(twoCameras(), { cameraId: 'cam2', startTime: 2, endTime: 4 });
    expect(shotsOf(after, 6).shots.map((r) => `${r.start}-${r.end}:${r.cameraId}`)).toEqual([
      '0-2:n_camera',
      '2-4:cam2',
      '4-6:n_camera',
    ]);
    expect(Object.values(after.nodes).some((n) => (n.type as string) === 'Shot')).toBe(false);
  });

  it('without endTime the shot runs to the next cut', () => {
    const after = run(twoCameras(), { cameraId: 'cam2', startTime: 2 });
    expect(onScreen(after, 1, 3, 100)).toEqual(['n_camera', 'cam2', 'cam2']);
  });

  it('a cut inside the span is removed, so the shot is not broken up', () => {
    let s = run(twoCameras(), { cameraId: 'cam2', startTime: 3 }); // a cut at 3 to cam2
    s = run(s, { cameraId: 'n_camera', startTime: 2, endTime: 5 });
    expect(onScreen(s, 1, 2.5, 3.5, 4.9, 5, 6)).toEqual([
      'n_camera',
      'n_camera',
      'n_camera',
      'n_camera',
      'cam2',
      'cam2',
    ]);
  });

  it('rejects endTime <= startTime (gate 4)', () => {
    const r = validatePlan(
      shotCreateMutator,
      { cameraId: 'cam2', startTime: 5, endTime: 1 },
      twoCameras(),
      's',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects when cameraId points at a non-Camera node (gate 4)', () => {
    const r = validatePlan(
      shotCreateMutator,
      { cameraId: 'n_box', startTime: 0 },
      twoCameras(),
      's',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it("says so when the only camera already films the whole film, rather than 'no socket'", () => {
    const r = validatePlan(
      shotCreateMutator,
      { cameraId: 'n_camera', startTime: 1 },
      buildDefaultDagState(),
      's',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("the scene's only camera");
  });
});

// ---------------------------------------------------------------------------
// P4 Wave C — render Mutators (THESIS §43)
// ---------------------------------------------------------------------------

import { addPassMutator } from './builders/addPass';

function buildSceneWithJob(): DagState {
  let s = buildSceneWithTime();
  s = makeSplitCamera(s, {
    objectId: 'cam',
    fov: 45,
    position: [0, 0, 5],
    connectTo: { node: 'scene', socket: 'camera' },
  }).state;
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'job',
    nodeType: 'RenderJob',
    params: { jobId: 'job', frameStart: 0, frameEnd: 1, fps: 30 },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'time', socket: 'out' },
    to: { node: 'job', socket: 'time' },
  }).next;
  return s;
}

describe('mutator.render.addPass', () => {
  it('beauty: emits addNode + 4 connect ops (scene/camera/time + job)', () => {
    const state = buildSceneWithJob();
    const r = validatePlan(
      addPassMutator,
      { jobId: 'job', passKind: 'beauty', passId: 'job_beauty' },
      state,
      'add beauty',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(5);
    const addOp = r.ops[0];
    expect(addOp.type).toBe('addNode');
    if (addOp.type === 'addNode') {
      expect(addOp.nodeType).toBe('BeautyPass');
      expect(addOp.nodeId).toBe('job_beauty');
    }
    const connects = r.ops.filter((o) => o.type === 'connect');
    expect(connects).toHaveLength(4);
    // Final connect lands on the job's pass-input socket.
    const tail = connects[connects.length - 1];
    if (tail.type === 'connect') {
      expect(tail.to).toEqual({ node: 'job', socket: 'pass-input' });
      expect(tail.from).toEqual({ node: 'job_beauty', socket: 'out' });
    }
  });

  it('id: picks IDPass node type', () => {
    const state = buildSceneWithJob();
    const r = validatePlan(addPassMutator, { jobId: 'job', passKind: 'id' }, state, 'add id');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const addOp = r.ops[0];
    if (addOp.type === 'addNode') {
      expect(addOp.nodeType).toBe('IDPass');
      expect(addOp.nodeId).toBe('job_id');
    }
  });

  it('depth: picks DepthPass node type (P5 §43 amendment, D-02)', () => {
    const state = buildSceneWithJob();
    const r = validatePlan(addPassMutator, { jobId: 'job', passKind: 'depth' }, state, 'add depth');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const addOp = r.ops[0];
    if (addOp.type === 'addNode') {
      expect(addOp.nodeType).toBe('DepthPass');
      expect(addOp.nodeId).toBe('job_depth');
    }
  });

  it('normal: picks NormalPass node type (P5 §43 amendment, D-02)', () => {
    const state = buildSceneWithJob();
    const r = validatePlan(
      addPassMutator,
      { jobId: 'job', passKind: 'normal' },
      state,
      'add normal',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const addOp = r.ops[0];
    if (addOp.type === 'addNode') {
      expect(addOp.nodeType).toBe('NormalPass');
      expect(addOp.nodeId).toBe('job_normal');
    }
  });

  it('twice-call deterministic for same spec', () => {
    const state = buildSceneWithJob();
    const a = validatePlan(
      addPassMutator,
      { jobId: 'job', passKind: 'beauty', passId: 'job_beauty' },
      state,
      'a',
    );
    const b = validatePlan(
      addPassMutator,
      { jobId: 'job', passKind: 'beauty', passId: 'job_beauty' },
      state,
      'a',
    );
    expect(a).toEqual(b);
  });

  it('rejects when jobId targets a non-RenderJob (gate 4)', () => {
    const state = buildSceneWithJob();
    const r = validatePlan(
      addPassMutator,
      { jobId: 'box', passKind: 'beauty' },
      state,
      'wrong target',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects when no Scene exists (gate 4)', () => {
    let s = emptyDagState();
    s = applyOp(s, { type: 'addNode', nodeId: 'time', nodeType: 'TimeSource', params: {} }).next;
    s = makeSplitCamera(s, { objectId: 'cam', fov: 45, position: [0, 0, 5] }).state;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'job',
      nodeType: 'RenderJob',
      params: { jobId: 'job' },
    }).next;
    const r = validatePlan(addPassMutator, { jobId: 'job', passKind: 'beauty' }, s, 'no scene');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// P5 Wave C — addAIPass Mutator (THESIS §28, §44)
// ---------------------------------------------------------------------------

import { addAIPassMutator } from './builders/addAIPass';

/**
 * Build a scene with a RenderJob that already has Beauty + Depth +
 * Normal passes wired (precondition for addAIPass with stylizedRealism).
 */
function buildSceneWithJobAndPasses(): DagState {
  let s = buildSceneWithJob();
  // Add three passes via direct ops (mirroring what addPass would emit).
  for (const [id, nodeType] of [
    ['beauty', 'BeautyPass'],
    ['depth', 'DepthPass'],
    ['normal', 'NormalPass'],
  ] as const) {
    s = applyOp(s, { type: 'addNode', nodeId: id, nodeType, params: {} }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: 'scene', socket: 'out' },
      to: { node: id, socket: 'scene' },
    }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: 'cam', socket: 'out' },
      to: { node: id, socket: 'camera' },
    }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: 'time', socket: 'out' },
      to: { node: id, socket: 'time' },
    }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: id, socket: 'out' },
      to: { node: 'job', socket: 'pass-input' },
    }).next;
  }
  return s;
}

describe('mutator.render.addAIPass', () => {
  it('emits Prompt + ComfyUIWorkflow + 5 connect ops in order', () => {
    const state = buildSceneWithJobAndPasses();
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'cinematic cube',
      },
      state,
      'add stylized',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 2 addNode + 5 connect (1 prompt → workflow + 3 pass → workflow + 1 time → workflow).
    expect(r.ops).toHaveLength(7);
    expect(r.ops[0].type).toBe('addNode');
    if (r.ops[0].type === 'addNode') {
      expect(r.ops[0].nodeType).toBe('Prompt');
    }
    expect(r.ops[1].type).toBe('addNode');
    if (r.ops[1].type === 'addNode') {
      expect(r.ops[1].nodeType).toBe('ComfyUIWorkflow');
      const params = r.ops[1].params as {
        graph: { apiJson: Record<string, unknown> };
        outputPath: string;
        lastGoodFrame: number;
      };
      // #1715 — the generic node holding the shipped workflow file, not a preset.
      expect(params).not.toHaveProperty('presetId');
      expect(Object.keys(params.graph.apiJson)).toEqual(Object.keys(STYLIZED_REALISM_WORKFLOW));
      // D-04: outputPath = ${jobOutputPath}/stylized_${sanitize(workflow)}
      expect(params.outputPath).toBe('renders/job/stylized_stylizedRealism');
      expect(params.lastGoodFrame).toBe(-1);
    }
    const connects = r.ops.slice(2).filter((o) => o.type === 'connect');
    expect(connects).toHaveLength(5);
    // Each pass on the file's input of its kind; the prompt on `prompt`.
    expect(
      connects.map((c) => (c.type === 'connect' ? `${c.from.node}>${c.to.socket}` : '')),
    ).toEqual([
      'job_stylizedRealism_prompt>prompt',
      'beauty>beauty',
      'depth>depth',
      'normal>normal',
      'time>time',
    ]);
  });

  it('inherits frame range from RenderJob when not explicitly overridden', () => {
    let s = buildSceneWithJobAndPasses();
    // Override the RenderJob's frame range.
    s = applyOp(s, {
      type: 'setParam',
      nodeId: 'job',
      paramPath: 'frameStart',
      value: 5,
    }).next;
    s = applyOp(s, {
      type: 'setParam',
      nodeId: 'job',
      paramPath: 'frameEnd',
      value: 25,
    }).next;
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'a cube',
      },
      s,
      'inherit range',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const wfOp = r.ops.find((o) => o.type === 'addNode' && o.nodeType === 'ComfyUIWorkflow');
    if (wfOp && wfOp.type === 'addNode') {
      const params = wfOp.params as { frameStart: number; frameEnd: number };
      expect(params.frameStart).toBe(5);
      expect(params.frameEnd).toBe(25);
    }
  });

  it('rejects when a required pass is missing on the RenderJob (precondition)', () => {
    let s = buildSceneWithJob(); // no passes wired
    // Wire only Beauty + Depth (missing Normal).
    for (const [id, nodeType] of [
      ['beauty', 'BeautyPass'],
      ['depth', 'DepthPass'],
    ] as const) {
      s = applyOp(s, { type: 'addNode', nodeId: id, nodeType, params: {} }).next;
      s = applyOp(s, {
        type: 'connect',
        from: { node: 'scene', socket: 'out' },
        to: { node: id, socket: 'scene' },
      }).next;
      s = applyOp(s, {
        type: 'connect',
        from: { node: 'cam', socket: 'out' },
        to: { node: id, socket: 'camera' },
      }).next;
      s = applyOp(s, {
        type: 'connect',
        from: { node: 'time', socket: 'out' },
        to: { node: id, socket: 'time' },
      }).next;
      s = applyOp(s, {
        type: 'connect',
        from: { node: id, socket: 'out' },
        to: { node: 'job', socket: 'pass-input' },
      }).next;
    }
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'a cube',
      },
      s,
      'missing pass',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.gate).toBe(4);
      expect(r.reason).toMatch(/Missing: \[normal\]/);
    }
  });

  it('rejects when jobId targets a non-RenderJob (gate 4)', () => {
    const state = buildSceneWithJobAndPasses();
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'box',
        workflow: 'stylizedRealism',
        promptText: 'x',
      },
      state,
      'wrong target',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects when the workflow is not one Basher ships (zod schema rejection — gate 2)', () => {
    const state = buildSceneWithJobAndPasses();
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'anime', // not shipped
        promptText: 'a cube',
      } as unknown as Parameters<typeof validatePlan>[1],
      state,
      'unknown preset',
    );
    expect(r.ok).toBe(false);
  });

  it('twice-call deterministic for same spec', () => {
    const state = buildSceneWithJobAndPasses();
    const a = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'a cube',
        promptId: 'p_test',
        workflowId: 'wf_test',
      },
      state,
      'a',
    );
    const b = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'a cube',
        promptId: 'p_test',
        workflowId: 'wf_test',
      },
      state,
      'a',
    );
    expect(a).toEqual(b);
  });

  it('sanitizes the workflow name in its outputPath (defense-in-depth)', () => {
    const state = buildSceneWithJobAndPasses();
    const r = validatePlan(
      addAIPassMutator,
      {
        jobId: 'job',
        workflow: 'stylizedRealism',
        promptText: 'a cube',
      },
      state,
      'sanitize',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const wfOp = r.ops.find((o) => o.type === 'addNode' && o.nodeType === 'ComfyUIWorkflow');
    if (wfOp && wfOp.type === 'addNode') {
      const params = wfOp.params as { outputPath: string };
      // No reserved chars survive in the constructed path.
      expect(params.outputPath).not.toMatch(/[[\].:]/);
    }
  });
});

// ---------------------------------------------------------------------------
// P5 Wave D — addStitch Mutator (THESIS §28, §44)
// ---------------------------------------------------------------------------

import { addStitchMutator } from './builders/addStitch';

function buildSceneWithJobAndWorkflow(): DagState {
  let s = buildSceneWithJobAndPasses();
  // Add a Prompt + ComfyUIWorkflow as if addAIPass had been called.
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'prompt',
    nodeType: 'Prompt',
    params: { text: 'a cube', negative: '', tags: [] },
  }).next;
  s = applyOp(s, {
    type: 'addNode',
    nodeId: 'cw',
    nodeType: 'ComfyUIWorkflow',
    params: {
      graph: { apiJson: STYLIZED_REALISM_WORKFLOW, meta: STYLIZED_REALISM_META },
      frameStart: 0,
      frameEnd: 4,
      lastGoodFrame: -1,
      outputPath: 'renders/job/stylized_stylizedRealism',
    },
  }).next;
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'prompt', socket: 'out' },
    to: { node: 'cw', socket: 'prompt' },
  }).next;
  for (const id of ['beauty', 'depth', 'normal'] as const) {
    s = applyOp(s, {
      type: 'connect',
      from: { node: id, socket: 'out' },
      to: { node: 'cw', socket: id },
    }).next;
  }
  s = applyOp(s, {
    type: 'connect',
    from: { node: 'time', socket: 'out' },
    to: { node: 'cw', socket: 'time' },
  }).next;
  return s;
}

describe('mutator.render.addStitch', () => {
  it('emits VideoStitch + 2 connect ops; outputPath defaults to ${jobOutputPath}/final.mp4', () => {
    const state = buildSceneWithJobAndWorkflow();
    const r = validatePlan(
      addStitchMutator,
      { jobId: 'job', workflowId: 'cw' },
      state,
      'add stitch',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(3);
    expect(r.ops[0].type).toBe('addNode');
    if (r.ops[0].type === 'addNode') {
      expect(r.ops[0].nodeType).toBe('VideoStitch');
      const params = r.ops[0].params as {
        codec: string;
        fps: number;
        outputPath: string;
      };
      expect(params.codec).toBe('h264');
      expect(params.outputPath).toBe('renders/job/final.mp4');
    }
    const connects = r.ops.slice(1).filter((o) => o.type === 'connect');
    expect(connects).toHaveLength(2);
  });

  it('rejects when workflowId is not a ComfyUIWorkflow', () => {
    const state = buildSceneWithJobAndWorkflow();
    const r = validatePlan(
      addStitchMutator,
      { jobId: 'job', workflowId: 'beauty' },
      state,
      'wrong type',
    );
    expect(r.ok).toBe(false);
  });

  it('rejects when jobId is not a RenderJob', () => {
    const state = buildSceneWithJobAndWorkflow();
    const r = validatePlan(
      addStitchMutator,
      { jobId: 'box', workflowId: 'cw' },
      state,
      'wrong job',
    );
    expect(r.ok).toBe(false);
  });

  it('explicit outputPath overrides default', () => {
    const state = buildSceneWithJobAndWorkflow();
    const r = validatePlan(
      addStitchMutator,
      {
        jobId: 'job',
        workflowId: 'cw',
        outputPath: 'renders/custom/movie.mp4',
      },
      state,
      'custom path',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    if (r.ops[0].type === 'addNode') {
      const params = r.ops[0].params as { outputPath: string };
      expect(params.outputPath).toBe('renders/custom/movie.mp4');
    }
  });

  it('twice-call deterministic for same spec', () => {
    const state = buildSceneWithJobAndWorkflow();
    const a = validatePlan(
      addStitchMutator,
      { jobId: 'job', workflowId: 'cw', stitchId: 's' },
      state,
      'a',
    );
    const b = validatePlan(
      addStitchMutator,
      { jobId: 'job', workflowId: 'cw', stitchId: 's' },
      state,
      'a',
    );
    expect(a).toEqual(b);
  });
});

describe('mutator.timeline.simplifyChannel', () => {
  function numberChannelWith(
    keyframes: Array<{ time: number; value: number; easing?: 'linear' | 'cubic' }>,
  ): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: {
        name: 'val',
        target: 'box',
        paramPath: 'opacity',
        keyframes: keyframes.map((k) => ({
          time: k.time,
          value: k.value,
          easing: k.easing ?? 'linear',
        })),
      },
    }).next;
    return s;
  }

  function vec3ChannelWith(
    keyframes: Array<{ time: number; value: [number, number, number] }>,
  ): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelVec3',
      params: {
        name: 'pos',
        target: 'box',
        paramPath: 'position',
        keyframes: keyframes.map((k) => ({ time: k.time, value: k.value, easing: 'cubic' })),
      },
    }).next;
    return s;
  }

  it('drops collinear interior keyframes on a Number channel', () => {
    // 5 keyframes on a straight line — RDP should keep endpoints only.
    const state = numberChannelWith([
      { time: 0, value: 0 },
      { time: 0.25, value: 0.25 },
      { time: 0.5, value: 0.5 },
      { time: 0.75, value: 0.75 },
      { time: 1, value: 1 },
    ]);
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'ch', tolerance: 0.01 },
      state,
      'simplify',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    const keyframes = op.value as Array<{ time: number; value: number }>;
    expect(keyframes).toHaveLength(2);
    expect(keyframes[0].time).toBe(0);
    expect(keyframes[1].time).toBe(1);
  });

  it('keeps a peak that exceeds tolerance', () => {
    // V-shape: midpoint deviates from the (0,0)→(1,0) line by 1 unit.
    const state = numberChannelWith([
      { time: 0, value: 0 },
      { time: 0.5, value: 1 },
      { time: 1, value: 0 },
    ]);
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'ch', tolerance: 0.01 },
      state,
      'peak',
    );
    // Peak deviates well beyond tolerance → all 3 kept; nothing to simplify → no ops.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(0);
  });

  it('aggressive tolerance flattens everything to endpoints', () => {
    const state = numberChannelWith([
      { time: 0, value: 0 },
      { time: 0.5, value: 1 },
      { time: 1, value: 0 },
    ]);
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'ch', tolerance: 1 },
      state,
      'flat',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    const keyframes = op.value as Array<{ time: number }>;
    expect(keyframes).toHaveLength(2);
  });

  it('preserves a constant axis on Vec3 (3D distance, not per-axis)', () => {
    // y is constant; x/z trace a 5-step segment along x with deviation
    // small enough that RDP simplifies the line.
    const state = vec3ChannelWith([
      { time: 0, value: [0, 5, 0] },
      { time: 0.25, value: [0.25, 5, 0] },
      { time: 0.5, value: [0.5, 5, 0] },
      { time: 0.75, value: [0.75, 5, 0] },
      { time: 1, value: [1, 5, 0] },
    ]);
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'ch', tolerance: 0.01 },
      state,
      'vec3 line',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    const keyframes = op.value as Array<{ time: number; value: [number, number, number] }>;
    expect(keyframes).toHaveLength(2);
    // Both endpoints' y must still be 5.
    expect(keyframes[0].value[1]).toBe(5);
    expect(keyframes[1].value[1]).toBe(5);
  });

  it('returns no-op for Quat / Color channels (skipped in v0.5)', () => {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch_q',
      nodeType: 'KeyframeChannelQuat',
      params: {
        name: 'rot',
        target: 'box',
        paramPath: 'rotation',
        keyframes: [
          { time: 0, value: [0, 0, 0, 1], easing: 'cubic' },
          { time: 0.5, value: [0, 0.707, 0, 0.707], easing: 'cubic' },
          { time: 1, value: [0, 1, 0, 0], easing: 'cubic' },
        ],
      },
    }).next;
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'ch_q', tolerance: 0.5 },
      s,
      'quat',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(0);
  });

  it('rejects when channelId is not a KeyframeChannel (gate 4)', () => {
    const state = numberChannelWith([{ time: 0, value: 0 }]);
    const r = validatePlan(
      simplifyChannelMutator,
      { channelId: 'box', tolerance: 0.1 },
      state,
      'wrong type',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// mutator.timeline.removeKeyframes — parameterized "remove keyframes by
// scope": scope:'all' supersedes the pre-P7 clearChannel Mutator (Blender
// Shift-Alt-I Clear); scope:{time} supersedes the P7-Wave-B deleteKeyframe
// Mutator (Blender Alt-I delete-at-playhead). Provenance: issue #60 /
// hetvabhasa H36 — V14's signature was widened to read `lossy[].kind`
// and caught the two as parameterization candidates of the same
// destructive op at different scales.
// ---------------------------------------------------------------------------

describe('mutator.timeline.removeKeyframes', () => {
  function stateWith2NumberSamples(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: {
        name: 'val',
        target: 'box',
        paramPath: 'opacity',
        keyframes: [
          { time: 0, value: 0, easing: 'linear' },
          { time: 1, value: 1, easing: 'linear' },
        ],
      },
    }).next;
    return s;
  }

  function stateWith3Vec3Samples(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelVec3',
      params: {
        name: 'pos',
        target: 'box',
        paramPath: 'position',
        keyframes: [
          { time: 0, value: [0, 0, 0], easing: 'cubic' },
          { time: 1, value: [10, 0, 0], easing: 'cubic' },
          { time: 2, value: [20, 0, 0], easing: 'cubic' },
        ],
      },
    }).next;
    return s;
  }

  // --- scope: 'all' (was clearChannel) ----------------------------------

  it("scope:'all' emits setParam(keyframes, []) on a populated channel", () => {
    const state = stateWith2NumberSamples();
    const r = validatePlan(
      removeKeyframesMutator,
      { channelId: 'ch', scope: 'all' },
      state,
      'clear',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(1);
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.paramPath).toBe('keyframes');
    expect(op.value).toEqual([]);
  });

  it("scope:'all' is a no-op when channel is already empty", () => {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: { name: 'val', target: 'box', paramPath: 'opacity', keyframes: [] },
    }).next;
    const r = validatePlan(removeKeyframesMutator, { channelId: 'ch', scope: 'all' }, s, 'noop');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(0);
  });

  // --- scope: { time } (was deleteKeyframe) -----------------------------

  it('scope:{time} removes the sample at an existing time → 2 samples, one setParam op', () => {
    const state = stateWith3Vec3Samples();
    const r = validatePlan(
      removeKeyframesMutator,
      { channelId: 'ch', scope: { time: 1 } },
      state,
      'del key',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(1);
    const op = r.ops[0];
    if (op.type !== 'setParam') throw new Error('expected setParam');
    expect(op.paramPath).toBe('keyframes');
    const keyframes = op.value as Array<{ time: number }>;
    expect(keyframes).toHaveLength(2);
    expect(keyframes.map((k) => k.time)).toEqual([0, 2]);
  });

  it('scope:{time} is a no-op when no sample exists at time (Blender Alt-I parity)', () => {
    const state = stateWith3Vec3Samples();
    const r = validatePlan(
      removeKeyframesMutator,
      { channelId: 'ch', scope: { time: 1.5 } },
      state,
      'del non-existent',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(0); // [] — state byte-unchanged, not a hard fail
  });

  // --- preconditions (gate 4) -------------------------------------------

  it('rejects when channelId is not a KeyframeChannel (gate 4)', () => {
    const state = stateWith3Vec3Samples();
    const r = validatePlan(
      removeKeyframesMutator,
      { channelId: 'box', scope: 'all' },
      state,
      'wrong type',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  it('rejects when channelId is missing from DAG (gate 4)', () => {
    const state = stateWith3Vec3Samples();
    const r = validatePlan(
      removeKeyframesMutator,
      { channelId: 'nonexistent', scope: 'all' },
      state,
      'missing',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.gate).toBe(4);
  });

  // --- registration -----------------------------------------------------

  it('is registered inside registerAllMutators() — V14 loop is NOT blind to it', () => {
    // The V14 collision loop iterates `listMutators()` AFTER
    // `registerAllMutators()`; a Mutator registered only at a separate
    // boot-time call list would be invisible to it. Asserting
    // membership here guarantees the V14 assertion exercises
    // removeKeyframes' (now-honest) signature.
    registerAllMutators();
    const names = listMutators().map((m) => m.name);
    expect(names).toContain('mutator.timeline.removeKeyframes');
    expect(names).not.toContain('mutator.timeline.clearChannel'); // retired
    expect(names).not.toContain('mutator.timeline.deleteKeyframe'); // retired
  });
});

// ---------------------------------------------------------------------------
// #283 Phase 4 — NLA agent mutators (createAction + addStrip)
// ---------------------------------------------------------------------------

describe('mutator.nla.createAction (author a target-less Action, V57)', () => {
  const CHANNELS = [
    {
      valueType: 'vec3' as const,
      paramPath: 'position',
      keyframes: [
        { time: 0, value: [0, 0, 0], easing: 'linear' as const },
        { time: 2, value: [2, 1, 0], easing: 'linear' as const },
      ],
    },
  ];

  it('emits a single addNode(Action) with the channel bundle + deterministic id', () => {
    const state = buildSceneWithTime();
    const result = validatePlan(
      createActionMutator,
      { name: 'walk', actionId: 'nla_act', channels: CHANNELS },
      state,
      'author a walk Action',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops).toHaveLength(1);
      const op = result.ops[0];
      expect(op.type).toBe('addNode');
      if (op.type === 'addNode') {
        expect(op.nodeType).toBe('Action');
        expect(op.nodeId).toBe('nla_act');
        expect((op.params as { channels: unknown[] }).channels).toHaveLength(1);
      }
    }
  });

  it('auto-mints nla_action_1 when actionId is omitted', () => {
    const state = buildSceneWithTime();
    const result = validatePlan(
      createActionMutator,
      { name: 'walk', channels: CHANNELS },
      state,
      'author',
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.ops[0].type === 'addNode') {
      expect(result.ops[0].nodeId).toBe('nla_action_1');
    }
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = buildSceneWithTime();
    const a = validatePlan(createActionMutator, { channels: CHANNELS }, state, 'a');
    const b = validatePlan(createActionMutator, { channels: CHANNELS }, state, 'a');
    expect(a).toEqual(b);
  });

  it('re-guards empty channels on the validatePlan-direct path (precondition)', () => {
    // The spec `.min(1)` fires only at safeParse; a validatePlan-direct caller passes
    // an already-parsed spec → the precondition re-guard must catch empty channels.
    const state = buildSceneWithTime();
    const result = validatePlan(createActionMutator, { channels: [] } as never, state, 'empty');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(4);
  });

  it('rejects a caller-supplied actionId that already exists', () => {
    let state = buildSceneWithTime();
    state = applyOp(state, {
      type: 'addNode',
      nodeId: 'nla_act',
      nodeType: 'Action',
      params: { name: 'x', channels: [] },
    }).next;
    const result = validatePlan(
      createActionMutator,
      { actionId: 'nla_act', channels: CHANNELS },
      state,
      'dup',
    );
    expect(result.ok).toBe(false);
  });
});

describe('mutator.nla.addStrip (place an Action into a Track)', () => {
  /** A scene with `box` (target) + an Action `nla_act`. */
  function sceneWithAction(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_act',
      nodeType: 'Action',
      params: {
        name: 'walk',
        channels: [
          {
            valueType: 'vec3',
            paramPath: 'position',
            keyframes: [
              { time: 0, value: [0, 0, 0], easing: 'linear' },
              { time: 2, value: [2, 1, 0], easing: 'linear' },
            ],
          },
        ],
      },
    }).next;
    return s;
  }

  it('trackId omitted → [addNode:Strip, addNode:Track, setParam:strips=[stripId]] (auto-track)', () => {
    const state = sceneWithAction();
    const result = validatePlan(
      addStripMutator,
      { action: 'nla_act', target: 'box', stripId: 'nla_s1' },
      state,
      'place',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops).toHaveLength(3);
      expect(result.ops[0].type).toBe('addNode');
      expect(result.ops[1].type).toBe('addNode');
      const strip = result.ops[0];
      const track = result.ops[1];
      const setStrips = result.ops[2];
      if (strip.type === 'addNode') expect(strip.nodeType).toBe('Strip');
      if (track.type === 'addNode') {
        expect(track.nodeType).toBe('Track');
        expect(track.nodeId).toBe('nla_track_1');
      }
      if (setStrips.type === 'setParam') {
        expect(setStrips.nodeId).toBe('nla_track_1');
        expect(setStrips.paramPath).toBe('strips');
        expect(setStrips.value).toEqual(['nla_s1']);
      }
    }
  });

  it('existing trackId → [addNode:Strip, setParam:strips] appends, prior strips preserved', () => {
    let state = sceneWithAction();
    state = applyOp(state, {
      type: 'addNode',
      nodeId: 'nla_trk',
      nodeType: 'Track',
      params: { name: 'Base', strips: ['existing_strip'], order: 0 },
    }).next;
    const result = validatePlan(
      addStripMutator,
      { action: 'nla_act', target: 'box', trackId: 'nla_trk', stripId: 'nla_s2' },
      state,
      'append',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops).toHaveLength(2);
      const setStrips = result.ops[1];
      if (setStrips.type === 'setParam') {
        expect(setStrips.nodeId).toBe('nla_trk');
        expect(setStrips.value).toEqual(['existing_strip', 'nla_s2']);
      }
    }
  });

  it('rejects a missing action, a non-Action action, and a missing target', () => {
    const state = sceneWithAction();
    expect(validatePlan(addStripMutator, { action: 'nope', target: 'box' }, state, 'x').ok).toBe(
      false,
    );
    expect(validatePlan(addStripMutator, { action: 'box', target: 'box' }, state, 'x').ok).toBe(
      false,
    ); // box is a BoxMesh, not an Action
    expect(
      validatePlan(addStripMutator, { action: 'nla_act', target: 'nope' }, state, 'x').ok,
    ).toBe(false);
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = sceneWithAction();
    const a = validatePlan(addStripMutator, { action: 'nla_act', target: 'box' }, state, 'p');
    const b = validatePlan(addStripMutator, { action: 'nla_act', target: 'box' }, state, 'p');
    expect(a).toEqual(b);
  });
});

describe('mutator.nla.setStripTiming / setStripBlend (edit a placed strip)', () => {
  /** A scene with `box`, an Action `nla_act`, and a Strip `nla_s` placing it. */
  function sceneWithStrip(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_act',
      nodeType: 'Action',
      params: { name: 'walk', channels: [] },
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_s',
      nodeType: 'Strip',
      params: { name: 's', action: 'nla_act', target: 'box' },
    }).next;
    return s;
  }

  it('setStripTiming emits one setParam per provided field in deterministic order', () => {
    const state = sceneWithStrip();
    const result = validatePlan(
      setStripTimingMutator,
      { stripId: 'nla_s', start: 1, timeScale: 2 },
      state,
      'retime',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops).toHaveLength(2);
      expect(result.ops.map((o) => (o.type === 'setParam' ? o.paramPath : o.type))).toEqual([
        'start',
        'timeScale',
      ]);
    }
  });

  it('setStripBlend emits one setParam per provided field (blendMode→influence→blendIn→blendOut)', () => {
    const state = sceneWithStrip();
    const result = validatePlan(
      setStripBlendMutator,
      { stripId: 'nla_s', blendIn: 0.5, influence: 0.8 },
      state,
      'blend',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops.map((o) => (o.type === 'setParam' ? o.paramPath : o.type))).toEqual([
        'influence',
        'blendIn',
      ]);
    }
  });

  it('re-guards an all-undefined spec on the validatePlan-direct path (precondition)', () => {
    const state = sceneWithStrip();
    const timing = validatePlan(setStripTimingMutator, { stripId: 'nla_s' } as never, state, 'x');
    expect(timing.ok).toBe(false);
    if (!timing.ok) expect(timing.gate).toBe(4);
    const blend = validatePlan(setStripBlendMutator, { stripId: 'nla_s' } as never, state, 'x');
    expect(blend.ok).toBe(false);
    if (!blend.ok) expect(blend.gate).toBe(4);
  });

  it('rejects a non-Strip target', () => {
    const state = sceneWithStrip();
    expect(validatePlan(setStripTimingMutator, { stripId: 'box', start: 1 }, state, 'x').ok).toBe(
      false,
    );
    expect(
      validatePlan(setStripBlendMutator, { stripId: 'nla_act', influence: 0.5 }, state, 'x').ok,
    ).toBe(false);
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = sceneWithStrip();
    const a = validatePlan(setStripTimingMutator, { stripId: 'nla_s', repeat: 3 }, state, 'r');
    const b = validatePlan(setStripTimingMutator, { stripId: 'nla_s', repeat: 3 }, state, 'r');
    expect(a).toEqual(b);
  });
});

describe('mutator.nla.setTrackState (order / mute / solo)', () => {
  function sceneWithTrack(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_trk',
      nodeType: 'Track',
      params: { name: 'Base', strips: [], order: 0 },
    }).next;
    return s;
  }

  it('emits one setParam per provided field in deterministic order (order→mute→solo)', () => {
    const state = sceneWithTrack();
    const result = validatePlan(
      setTrackStateMutator,
      { trackId: 'nla_trk', order: 2, mute: true, solo: false },
      state,
      'track',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops.map((o) => (o.type === 'setParam' ? o.paramPath : o.type))).toEqual([
        'order',
        'mute',
        'solo',
      ]);
    }
  });

  it('re-guards an all-undefined spec on the validatePlan-direct path (precondition)', () => {
    const state = sceneWithTrack();
    const result = validatePlan(setTrackStateMutator, { trackId: 'nla_trk' } as never, state, 'x');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(4);
  });

  it('rejects a non-Track target', () => {
    const state = sceneWithTrack();
    expect(validatePlan(setTrackStateMutator, { trackId: 'box', mute: true }, state, 'x').ok).toBe(
      false,
    );
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = sceneWithTrack();
    const a = validatePlan(setTrackStateMutator, { trackId: 'nla_trk', order: 1 }, state, 'o');
    const b = validatePlan(setTrackStateMutator, { trackId: 'nla_trk', order: 1 }, state, 'o');
    expect(a).toEqual(b);
  });
});

describe('mutator.pose.setPoseLayerState (weight / mute / solo)', () => {
  function sceneWithPoseLayer(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'pl',
      nodeType: 'PoseLayer',
      params: { members: [{ bone: 'Bone1', rotationMode: 'XYZ', rotation: [0, 0, 30] }] },
    }).next;
    return s;
  }

  it('emits one setParam per provided field in deterministic order (weight→mute→solo)', () => {
    const state = sceneWithPoseLayer();
    const result = validatePlan(
      setPoseLayerStateMutator,
      { layerId: 'pl', weight: 0.5, mute: true, solo: false },
      state,
      'layer',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ops.map((o) => (o.type === 'setParam' ? o.paramPath : o.type))).toEqual([
        'weight',
        'mute',
        'solo',
      ]);
    }
  });

  it('re-guards an all-undefined spec on the validatePlan-direct path (precondition)', () => {
    const state = sceneWithPoseLayer();
    const result = validatePlan(setPoseLayerStateMutator, { layerId: 'pl' } as never, state, 'x');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gate).toBe(4);
  });

  it('rejects a non-PoseLayer target', () => {
    const state = sceneWithPoseLayer();
    expect(
      validatePlan(setPoseLayerStateMutator, { layerId: 'box', weight: 0.5 }, state, 'x').ok,
    ).toBe(false);
  });

  it('twice-call returns the same Op[] (deterministic)', () => {
    const state = sceneWithPoseLayer();
    const a = validatePlan(setPoseLayerStateMutator, { layerId: 'pl', weight: 0.3 }, state, 'o');
    const b = validatePlan(setPoseLayerStateMutator, { layerId: 'pl', weight: 0.3 }, state, 'o');
    expect(a).toEqual(b);
  });
});

// ---------------------------------------------------------------------------
// V14 DEEPER NON-REDUNDANCY — Op-shape probe (issue #22)
//
// The contract-signature guard above ("V14: no two Mutators share the same
// contract signature") catches contract clones. It does NOT catch the
// deeper smell: two Mutators whose contract signatures DIFFER (a tweaked
// `preserves`, a different `requiredNodeTypes`) but which still emit an
// IDENTICAL Op-shape on a real probe scene. That is a
// parameterization-vs-fork case the mechanical signature cannot see — the
// exact class issue #60 surfaced one level up (clearChannel vs
// deleteKeyframe were the same destructive op at different scales; the
// only honest discriminator lived in `lossy`, not in the op stream).
//
// This probe runs each registered Mutator through `validatePlan` on a
// scene topology it actually applies to, reduces `plan.ops` to a
// structural shape signature (type + paramPath / socket shape / nodeType;
// ids, values and literals stripped), and asserts no two Mutators share an
// identical signature.
//
// FIRST RUN FINDING (resolved, see `shapeSignature` below): the raw
// op-shape signature collided keyframe vs simplifyChannel — both emit
// `[setParam('keyframes', …)]` because a channel's whole keyframes array
// is one value-typed param. Classified as a legitimate
// same-shape-different-domain case (their honest discriminator lives in
// the contract's preserves/lossy, NOT the op vocabulary — unlike #60
// where BOTH matched). Per the issue's own "accept a per-type signature"
// caveat, the signature now appends the same honest contract
// discriminator the contract-signature V14 already uses. A collision
// here therefore still means a real #60-class finding (op-shape AND
// discriminator both match).
//
// Architecture decision (the issue's "small architecture decision"): NO
// production `probeSpec` hook on MutatorDefinition — that would touch all
// 16 builders for a test-only concern. Instead the probe table lives
// here, reusing the existing scene builders (different Mutators
// legitimately need different topologies — that is why those builders
// exist). Two extra local builders (`buildSceneWithChannel`,
// `buildSceneForRetarget`) cover the channel-family and retarget
// topologies the 5 render/scene builders do not carry.
//
// Completeness guard (the H36 lesson — a probe tuned-to-green or gone
// blind is worthless): every name in `listMutators()` MUST have a
// probe-table entry, exactly like the registration-membership guard from
// #60. A new Mutator added without a probe entry fails CI.
// ---------------------------------------------------------------------------

import {
  rotateMutator as _rotateM,
  translateMutator as _translateM,
  scaleMutator as _scaleM,
  setMaterialColorMutator as _setColorM,
  setObjectSlotMaterialMutator as _setSlotM,
  duplicateMutator as _dupM,
  deleteNodeMutator as _delM,
  addChannelMutator as _addChannelM,
  keyframeMutator as _keyframeM,
  simplifyChannelMutator as _simplifyM,
  removeKeyframesMutator as _removeKfM,
  shotCreateMutator as _shotM,
  cameraTrajectoryMutator as _cameraTrajM,
  constrainMutator as _constrainM,
  unconstrainMutator as _unconstrainM,
  setHiddenMutator as _setHiddenM,
  setOutputMutator as _setOutputM,
  poseBoneMutator as _poseBoneM,
  setPoseMemberModeMutator as _setPoseMemberModeM,
  setPoseLayerStateMutator as _setPoseLayerStateM,
  editPoseLayerStackMutator as _editPoseLayerStackM,
  renameBoneMutator as _renameBoneM,
  editSkeletonMutator as _editSkeletonM,
  addIkMutator as _addIkM,
  bindSkinMutator as _bindSkinM,
  bakePoseMutator as _bakePoseM,
  wrapInRigMutator as _wrapInRigM,
  collapseToTemplateMutator as _collapseM,
  addTemplateInstanceMutator as _instanceM,
  retargetMutator as _retargetM,
  addPassMutator as _addPassM,
  addAIPassMutator as _addAIPassM,
  addStitchMutator as _addStitchM,
  randomizeMutator as _randomizeM,
  addModifierMutator as _addModifierM,
  addChannelModifierMutator as _addChannelModifierM,
  setChannelExtendMutator as _setChannelExtendM,
  setKeyframeInterpMutator as _setKeyframeInterpM,
  createActionMutator as _createActionM,
  addStripMutator as _addStripM,
  setStripTimingMutator as _setStripTimingM,
  setStripBlendMutator as _setStripBlendM,
  setTrackStateMutator as _setTrackStateM,
  setComponentScopeMutator as _setComponentScopeM,
} from './index';
import type { MutatorDefinition, MutatorValidationResult } from './index';
import type { Op } from '../../core/dag/types';
import { applyOps } from '../../core/dag/ops';

describe('V14 deeper non-redundancy — Op-shape probe (issue #22)', () => {
  // A channel scene: collinear KeyframeChannelNumber so simplifyChannel
  // actually emits a setParam (a flat/no-op channel would emit zero ops
  // and the probe would compare empty signatures). The free-floating
  // channel `ch` (v0.7 #199 / V57 — no AnimationLayer) serves keyframe /
  // simplifyChannel / removeKeyframes.
  function buildSceneWithChannel(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'ch',
      nodeType: 'KeyframeChannelNumber',
      params: {
        name: 'val',
        target: 'box',
        paramPath: 'opacity',
        // 5 collinear samples — RDP drops the 3 interior ones, so
        // simplifyChannel emits a real setParam (not a no-op).
        keyframes: [
          { time: 0, value: 0, easing: 'linear' },
          { time: 0.25, value: 0.25, easing: 'linear' },
          { time: 0.5, value: 0.5, easing: 'linear' },
          { time: 0.75, value: 0.75, easing: 'linear' },
          { time: 1, value: 1, easing: 'linear' },
        ],
      },
    }).next;
    return s;
  }

  // retarget needs an AnimationClip WIRED TO ITS OWN RIG + two Skeletons.
  // buildSceneWithTime already carries `time` (unused by the retarget since
  // #901 — the emitted node is time-free — but harmless); Skeleton /
  // AnimationClip default params are valid as-is. The clip→skeleton edge is
  // load-bearing: a clip's keyframes are bone INDICES, so the retarget reads
  // the source rig off the clip's own edge rather than off the spec.
  function buildSceneForRetarget(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'src_skel',
      nodeType: 'Skeleton',
      params: {},
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'tgt_skel',
      nodeType: 'Skeleton',
      params: {},
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'src_clip',
      nodeType: 'AnimationClip',
      params: {},
    }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: 'src_skel', socket: 'out' },
      to: { node: 'src_clip', socket: 'skeleton' },
    }).next;
    return s;
  }

  // #993 / #1244 — a probe scene for poseBone: an armature Object standing a skeleton whose params
  // carry the bone, so the precondition can find it (a `Skeleton` with `params: {}` names no bones
  // to the mutator, which reads the skeleton's own list).
  // #1242 — one pose layer holding one static member; the mode change rewrites only its params.
  function buildSceneForPoseLayer(): DagState {
    return applyOp(emptyDagState(), {
      type: 'addNode',
      nodeId: 'pl_layer',
      nodeType: 'PoseLayer',
      params: { members: [{ bone: 'Bone1', rotationMode: 'XYZ', rotation: [0, 0, 30] }] },
    }).next;
  }

  // #1201 — an armature Object standing the default 3-bone skeleton, posed through one layer that
  // keys `torso`: the rename rewrites the skeleton and the layer.
  function buildSceneForBoneRename(): DagState {
    let s = applyOp(emptyDagState(), {
      type: 'addNode',
      nodeId: 'br_skel',
      nodeType: 'Skeleton',
      params: {},
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'br_layer',
      nodeType: 'PoseLayer',
      params: { members: [{ bone: 'torso', rotationMode: 'XYZ', rotation: [0, 0, 30] }] },
    }).next;
    s = applyOp(s, { type: 'addNode', nodeId: 'br_arm', nodeType: 'Object', params: {} }).next;
    for (const [from, fromSocket, to, toSocket] of [
      ['br_skel', 'out', 'br_arm', 'data'],
      ['br_skel', 'pose', 'br_layer', 'pose'],
      ['br_layer', 'out', 'br_arm', 'pose'],
    ] as const) {
      s = applyOp(s, {
        type: 'connect',
        from: { node: from, socket: fromSocket },
        to: { node: to, socket: toSocket },
      }).next;
    }
    return s;
  }

  // #1215 — the same armature with its layer keyed over a second, baked at that layer.
  function buildSceneForPoseBake(): DagState {
    let s = buildSceneForBoneRename();
    s = applyOp(s, {
      type: 'setParam',
      nodeId: 'br_layer',
      paramPath: 'channels',
      value: [
        {
          bone: 'torso',
          component: 'rotation',
          keyframes: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 90] },
          ],
        },
      ],
    }).next;
    return s;
  }

  // #1357 — the bone-rename scene with a second layer over its base, which is what a wrap takes
  // (the base layer is the character's motion and is refused).
  function buildSceneForRigWrap(): DagState {
    let s = buildSceneForBoneRename();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'wr_layer',
      nodeType: 'PoseLayer',
      params: { name: 'over', mode: 'additive', members: [] },
    }).next;
    s = applyOp(s, {
      type: 'connect',
      from: { node: 'br_layer', socket: 'out' },
      to: { node: 'wr_layer', socket: 'pose' },
    }).next;
    return applyOp(s, {
      type: 'connect',
      from: { node: 'wr_layer', socket: 'out' },
      to: { node: 'br_arm', socket: 'pose' },
      replace: true,
    }).next;
  }

  function buildSceneForPoseBone(): DagState {
    let s = applyOp(emptyDagState(), {
      type: 'addNode',
      nodeId: 'pb_skel',
      nodeType: 'Skeleton',
      params: {
        bones: [{ name: 'mixamorig_Hips', parent: -1, position: [0, 0, 0], rotation: [0, 0, 0] }],
      },
    }).next;
    s = applyOp(s, { type: 'addNode', nodeId: 'pb_arm', nodeType: 'Object', params: {} }).next;
    return applyOp(s, {
      type: 'connect',
      from: { node: 'pb_skel', socket: 'out' },
      to: { node: 'pb_arm', socket: 'data' },
    }).next;
  }

  // #283 Phase 4 (NLA agent mutators) — a scene carrying the Action/Strip/Track
  // trio addStrip/createAction probe against: `box` (target, from buildSceneWithTime)
  // + an Action `nla_act` (one vec3 position channel) + a Strip + a Track `nla_trk`
  // that already holds the strip (so the addStrip probe can append to an EXISTING
  // track → the deterministic [addNode:Strip, setParam:strips] op-shape, no auto-Track).
  function buildSceneForNla(): DagState {
    let s = buildSceneWithTime();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_act',
      nodeType: 'Action',
      params: {
        name: 'walk',
        channels: [
          {
            valueType: 'vec3',
            paramPath: 'position',
            keyframes: [
              { time: 0, value: [0, 0, 0], easing: 'linear' },
              { time: 2, value: [2, 1, 0], easing: 'linear' },
            ],
          },
        ],
      },
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_strip',
      nodeType: 'Strip',
      params: { name: 's', action: 'nla_act', target: 'box', start: 0 },
    }).next;
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'nla_trk',
      nodeType: 'Track',
      params: { name: 'Base', strips: ['nla_strip'], order: 0 },
    }).next;
    return s;
  }

  // Probe table: every registered Mutator → a builder that yields a scene
  // it applies to + a real, valid spec resolving against THAT scene's
  // node ids (adapted from each Mutator's specExample). A probe spec that
  // gate-rejects is a broken probe → the test fails loudly with the
  // rejection reason; it is never skipped.
  // #667 — setComponentScope needs a node that ALREADY declares a `scope` param.
  // ArrayModifier is the cheapest one; the mutator's eligibility check reads the schema,
  // so any of the six would do and none of them is named in the production code.
  function buildSceneWithScopedOperator(): DagState {
    return applyOp(buildSplitScene().state, {
      type: 'addNode',
      nodeId: 'arr',
      nodeType: 'ArrayModifier',
      params: {},
    }).next;
  }

  // #1557 — a Fit read by a Math read by a driver on the box: the Math collapses into a template.
  function buildSceneForTemplate(): DagState {
    const ops: Op[] = [
      { type: 'addNode', nodeId: 'tk', nodeType: 'Fit', params: {} },
      { type: 'addNode', nodeId: 'tm', nodeType: 'Math', params: {} },
      { type: 'connect', from: { node: 'tk', socket: 'out' }, to: { node: 'tm', socket: 'a' } },
      {
        type: 'addNode',
        nodeId: 'td',
        nodeType: 'ParamDriver',
        params: {
          target: 'n_box',
          paramPath: 'material.metalness',
          blendMode: 'replace',
          order: 0,
        },
      },
      { type: 'connect', from: { node: 'tm', socket: 'out' }, to: { node: 'td', socket: 'in' } },
    ];
    return ops.reduce((s, op) => applyOp(s, op).next, buildDefaultDagState());
  }
  function buildSceneWithTemplate(): DagState {
    const scene = buildSceneForTemplate();
    const r = validatePlan(
      _collapseM as MutatorDefinition<unknown>,
      { nodes: ['tm'], name: 'Scale' },
      scene,
      'probe setup',
    );
    if (!r.ok) throw new Error(r.reason);
    // One batch, as the store applies it: halfway through, the Math feeds the instance and the
    // driver both, which only the graph the batch ends in is judged on (#1623).
    return applyOps(scene, r.ops).next;
  }

  interface ProbeEntry {
    mutator: MutatorDefinition<unknown>;
    build: () => DagState;
    spec: unknown;
  }

  const PROBE_TABLE: Record<string, ProbeEntry> = {
    'mutator.rotate': {
      mutator: _rotateM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], axis: 'y', deltaDeg: 45 },
    },
    'mutator.translate': {
      mutator: _translateM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], delta: [1, 0, 0] },
    },
    'mutator.scale': {
      mutator: _scaleM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], factor: 2 },
    },
    'mutator.setMaterialColor': {
      mutator: _setColorM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], color: '#00ff00' },
    },
    // #645 P4 — slot 0 because `buildScene`'s cube declares exactly one slot, and this
    // Mutator REFUSES an index the data has no slot for. A probe spec that gate-rejects is
    // a broken probe, so the index is chosen against the fixture rather than at random.
    'mutator.setObjectSlotMaterial': {
      mutator: _setSlotM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], slotIndex: 0, color: '#00ff00' },
    },
    'mutator.duplicate': {
      mutator: _dupM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'], offset: [1, 0, 0] },
    },
    'mutator.deleteNode': {
      mutator: _delM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: { targetSelectors: ['box'] },
    },
    'mutator.timeline.addChannel': {
      mutator: _addChannelM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: {
        target: 'box',
        paramPath: 'position',
        valueType: 'vec3',
        channelId: 'box_pos_channel',
        initialKeyframe: { time: 0, value: [0, 0, 0], easing: 'cubic' },
      },
    },
    'mutator.timeline.keyframe': {
      mutator: _keyframeM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', time: 0.5, value: 9 },
    },
    'mutator.timeline.simplifyChannel': {
      mutator: _simplifyM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', tolerance: 0.01 },
    },
    'mutator.timeline.removeKeyframes': {
      mutator: _removeKfM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', scope: { time: 0.5 } },
    },
    'mutator.shot.create': {
      mutator: _shotM as MutatorDefinition<unknown>,
      // #1666 — a shot cuts between cameras, so the probe has two: the default's and `cam2`.
      build: () =>
        makeSplitCamera(buildDefaultDagState(), { objectId: 'cam2', position: [10, 0, 0] }).state,
      spec: { cameraId: 'cam2', startTime: 2, endTime: 4 },
    },
    // A3 (#774). `buildSceneWithJob` is the one fixture carrying a camera, and the
    // camera is the whole subject here — the Follow-Path and the Track-To both name
    // it as their `target`.
    'mutator.camera.trajectory': {
      mutator: _cameraTrajM as MutatorDefinition<unknown>,
      build: buildSceneWithJob,
      spec: {
        cameraId: 'cam',
        subjectId: 'box',
        name: 'arc',
        points: [
          [4, 2, 3],
          [0, 2, 5],
          [-4, 2, 3],
        ],
      },
    },
    'mutator.constrain': {
      mutator: _constrainM as MutatorDefinition<unknown>,
      // The product's default project, not a mutator fixture: a Track-To's aim needs a world
      // position, which only a render root gives, and the fixtures here carry none — on them
      // constrain refuses, correctly, because the aim would silently fall back to the origin.
      build: buildDefaultDagState,
      spec: { target: 'n_camera', type: 'TrackTo', to: 'n_box' },
    },
    'mutator.unconstrain': {
      mutator: _unconstrainM as MutatorDefinition<unknown>,
      build: () =>
        applyOp(buildDefaultDagState(), {
          type: 'addNode',
          nodeId: 'cam_aim',
          nodeType: 'TrackTo',
          params: { target: 'n_camera', aimNode: 'n_box' },
        }).next,
      spec: { target: 'n_camera', type: 'TrackTo' },
    },
    'mutator.setHidden': {
      mutator: _setHiddenM as MutatorDefinition<unknown>,
      build: buildDefaultDagState,
      spec: { targetSelectors: ['n_box'], hidden: true },
    },
    'mutator.setOutput': {
      mutator: _setOutputM as MutatorDefinition<unknown>,
      // A second render output to bind: the default's one is already bound, an empty plan.
      build: () =>
        applyOp(buildDefaultDagState(), {
          type: 'addNode',
          nodeId: 'n_render_2',
          nodeType: 'RenderOutput',
          params: { postFx: { tonemap: 'ACES', smaa: true }, width: 640, height: 480 },
          inputs: { scene: { node: 'n_scene', socket: 'out' } },
        }).next,
      spec: { output: 'render', targetSelectors: ['n_render_2'] },
    },
    'mutator.animate.poseBone': {
      mutator: _poseBoneM as MutatorDefinition<unknown>,
      build: buildSceneForPoseBone,
      spec: { object: 'pb_arm', bone: 'mixamorig_Hips', rotation: [0, 0, 45] },
    },
    'mutator.animate.setPoseMemberMode': {
      mutator: _setPoseMemberModeM as MutatorDefinition<unknown>,
      build: buildSceneForPoseLayer,
      spec: { layer: 'pl_layer', bone: 'Bone1', rotationMode: 'quaternion' },
    },
    'mutator.pose.setPoseLayerState': {
      mutator: _setPoseLayerStateM as MutatorDefinition<unknown>,
      build: buildSceneForPoseLayer,
      spec: { layerId: 'pl_layer', weight: 0.5 },
    },
    // #1927 — a layer added on top of the armature's stack: the tab's + Add Layer plan.
    'mutator.pose.editPoseLayerStack': {
      mutator: _editPoseLayerStackM as MutatorDefinition<unknown>,
      build: buildSceneForBoneRename,
      spec: { object: 'br_arm', edit: { op: 'add' } },
    },
    'mutator.animate.bakePose': {
      mutator: _bakePoseM as MutatorDefinition<unknown>,
      build: buildSceneForPoseBake,
      spec: { object: 'br_arm', at: 'br_layer', poses: { nth: 2 } },
    },
    'mutator.graph.collapseToTemplate': {
      mutator: _collapseM as MutatorDefinition<unknown>,
      build: buildSceneForTemplate,
      spec: { nodes: ['tm'], name: 'Scale' },
    },
    'mutator.graph.addTemplateInstance': {
      mutator: _instanceM as MutatorDefinition<unknown>,
      build: buildSceneWithTemplate,
      spec: { template: 'Scale', inputs: { tk: 'tk' } },
    },
    'mutator.animate.wrapInRig': {
      mutator: _wrapInRigM as MutatorDefinition<unknown>,
      build: buildSceneForRigWrap,
      spec: { object: 'br_arm', layers: ['wr_layer'] },
    },
    'mutator.animate.renameBone': {
      mutator: _renameBoneM as MutatorDefinition<unknown>,
      build: buildSceneForBoneRename,
      spec: { object: 'br_arm', bone: 'torso', name: 'spine' },
    },
    'mutator.rig.editSkeleton': {
      mutator: _editSkeletonM as MutatorDefinition<unknown>,
      build: buildSceneForBoneRename,
      spec: { object: 'br_arm', edit: { op: 'extrude', from: 'torso' } },
    },
    'mutator.rig.addIk': {
      mutator: _addIkM as MutatorDefinition<unknown>,
      build: buildSceneForBoneRename,
      spec: { object: 'br_arm', bone: 'head' },
    },
    'mutator.rig.bindSkin': {
      mutator: _bindSkinM as MutatorDefinition<unknown>,
      // A stored cylinder and a three-bone armature, neither imported (#1353).
      build: () =>
        skinBindSceneOps().reduce((s, op) => applyOp(s, op).next, buildDefaultDagState()),
      spec: { mesh: BIND.mesh, armature: BIND.armature },
    },
    'mutator.animation.retarget': {
      mutator: _retargetM as MutatorDefinition<unknown>,
      build: buildSceneForRetarget,
      spec: {
        sourceId: 'src_clip',
        sourceSkeletonId: 'src_skel',
        targetSkeletonId: 'tgt_skel',
        mapPresetId: 'mixamoToGltf',
        outputClipId: 'src_clip_retargeted',
      },
    },
    'mutator.render.addPass': {
      mutator: _addPassM as MutatorDefinition<unknown>,
      build: buildSceneWithJob,
      spec: { jobId: 'job', passKind: 'beauty', passId: 'job_beauty' },
    },
    'mutator.render.addAIPass': {
      mutator: _addAIPassM as MutatorDefinition<unknown>,
      build: buildSceneWithJobAndPasses,
      spec: { jobId: 'job', workflow: 'stylizedRealism', promptText: 'cinematic cube' },
    },
    'mutator.render.addStitch': {
      mutator: _addStitchM as MutatorDefinition<unknown>,
      build: buildSceneWithJobAndWorkflow,
      spec: { jobId: 'job', workflowId: 'cw' },
    },
    // P7.2 — issue #26 path B. `box` + `sibling` are both BoxMesh
    // (material.color + rotation vec3 + size vec3 → all three properties
    // compatible per canColor/canRotation/canScale). Deliberately NOT
    // `sphere` (SphereMesh lacks `rotation` → D-10 gate-4 reject → 0 ops
    // → probe goes blind, the exact #22-sister of H36). Seed pinned so
    // the probe sees a deterministic 6-op stream every run.
    'mutator.randomize': {
      mutator: _randomizeM as MutatorDefinition<unknown>,
      build: buildScene,
      spec: {
        targetSelectors: ['box', 'sibling'],
        properties: ['color', 'rotation', 'scale'],
        ranges: {
          color: { h: [0, 360], s: [0.5, 1], l: [0.4, 0.6] },
          rotation: { axis: 'random', degRange: [0, 360] },
          scale: { factor: [0.5, 1.5] },
        },
        seed: 42,
      },
    },
    // #498 — RE-ANCHORED onto the SPLIT cube. This entry used `buildScene`, whose 'box'
    // is a fused `BoxMesh` — a retired relic that emits 'SceneObject', not 'ObjectData'.
    // The probe only BUILDS ops and compares their shapes, never applying them, so the
    // invalid wiring (a SceneObject into a socket that takes ObjectData) was never
    // validated and the stale fixture went on passing. Gating the accept on the
    // modifier's own predicate is what surfaced it. The rest of `buildScene`'s fused
    // fixtures are #476's scope, not this slice's.
    'mutator.geometry.addModifier': {
      mutator: _addModifierM as MutatorDefinition<unknown>,
      build: () => buildSplitScene().state,
      spec: { target: 'box', modifierType: 'ArrayModifier', count: 3, offset: [2, 0, 0] },
    },
    // #281 — F-Modifier on the collinear `ch` channel. Emits setParam('modifiers');
    // a distinct paramPath from keyframe/simplify's setParam('keyframes').
    'mutator.timeline.addChannelModifier': {
      mutator: _addChannelModifierM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', modifierType: 'noise' },
    },
    // #281 — per-side extrapolation. Emits setParam('extendBefore')+('extendAfter'):
    // a distinct op-shape from every other channel mutator.
    'mutator.timeline.setChannelExtend': {
      mutator: _setChannelExtendM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', before: 'slope', after: 'slope' },
    },
    // #281 — per-keyframe interp. Emits setParam('keyframes') — same op-shape as
    // keyframe/simplify, distinguished by the contract discriminator (drops
    // animation-shape, lossy:['prior-interpolation']), the #22 resolution.
    'mutator.timeline.setKeyframeInterp': {
      mutator: _setKeyframeInterpM as MutatorDefinition<unknown>,
      build: buildSceneWithChannel,
      spec: { channelId: 'ch', scope: 'all', easing: 'back' },
    },
    // #283 Phase 4 — createAction emits [addNode:Action] (unique nodeType);
    // its all-8-inert contract discriminator is unique too.
    'mutator.nla.createAction': {
      mutator: _createActionM as MutatorDefinition<unknown>,
      build: buildSceneForNla,
      spec: {
        name: 'walk',
        actionId: 'probe_act',
        channels: [
          {
            valueType: 'vec3',
            paramPath: 'position',
            keyframes: [
              { time: 0, value: [0, 0, 0], easing: 'linear' },
              { time: 2, value: [2, 1, 0], easing: 'linear' },
            ],
          },
        ],
      },
    },
    // #283 Phase 4 — addStrip against an EXISTING track emits
    // [addNode:Strip, setParam:strips] — a distinct op-shape; requiredNodeTypes:['Action']
    // is the honest contract discriminator (clears the keyframe preserves-7 collision).
    'mutator.nla.addStrip': {
      mutator: _addStripM as MutatorDefinition<unknown>,
      build: buildSceneForNla,
      spec: { action: 'nla_act', target: 'box', trackId: 'nla_trk', stripId: 'probe_strip' },
    },
    // #283 Phase 4 inc 4B — setStripTiming emits [setParam:start, setParam:timeScale];
    // setStripBlend emits [setParam:blendMode, setParam:influence] — distinct op-shapes
    // (paramPath sets), separated from each other by their honest lossy kinds too.
    'mutator.nla.setStripTiming': {
      mutator: _setStripTimingM as MutatorDefinition<unknown>,
      build: buildSceneForNla,
      spec: { stripId: 'nla_strip', start: 1, timeScale: 2 },
    },
    'mutator.nla.setStripBlend': {
      mutator: _setStripBlendM as MutatorDefinition<unknown>,
      build: buildSceneForNla,
      spec: { stripId: 'nla_strip', blendMode: 'combine', influence: 0.5 },
    },
    // #283 Phase 4 inc 4C — setTrackState emits [setParam:order, setParam:mute,
    // setParam:solo] on nla_trk — a distinct op-shape; requiredNodeTypes:['Track'] is the
    // honest signature discriminator vs the set-Strip family.
    'mutator.nla.setTrackState': {
      mutator: _setTrackStateM as MutatorDefinition<unknown>,
      build: buildSceneForNla,
      spec: { trackId: 'nla_trk', order: 1, mute: true, solo: false },
    },
    // #667 — emits setParam('scope') on the operator itself: a paramPath no other
    // Mutator writes, so the op-shape signature is distinct by construction.
    'mutator.setComponentScope': {
      mutator: _setComponentScopeM as MutatorDefinition<unknown>,
      build: buildSceneWithScopedOperator,
      spec: { nodeId: 'arr', scope: '0-5' },
    },
  };

  // Reduce one Op to a structural shape token: keep STRUCTURE
  // (type, paramPath, socket names, nodeType), strip ids / values /
  // literals. The granularity is deliberate — nodeType + paramPath +
  // socket shape is what distinguishes a parameterization (same shape,
  // different scale) from a legitimate distinct op (different domain).
  function opShape(op: Op): unknown {
    switch (op.type) {
      case 'addNode':
        return { type: 'addNode', nodeType: op.nodeType };
      case 'removeNode':
        return { type: 'removeNode' };
      case 'setParam':
        return { type: 'setParam', paramPath: op.paramPath };
      case 'connect':
        return {
          type: 'connect',
          fromSocket: op.from.socket,
          toSocket: op.to.socket,
        };
      case 'disconnect':
        return {
          type: 'disconnect',
          fromSocket: op.from.socket,
          toSocket: op.to.socket,
        };
      case 'setMeta':
        return { type: 'setMeta', position: op.position !== undefined };
      case 'setSpareParam':
      case 'removeSpareParam':
        return { type: op.type, key: op.key };
      case 'setOutput':
        return { type: 'setOutput', name: op.name };
      default: {
        // Exhaustiveness: a new Op variant must extend this reducer or
        // the probe silently goes blind to it (the H36 trap one level
        // down). Fail loudly instead.
        const _exhaustive: never = op;
        throw new Error(`opShape: unhandled Op variant ${JSON.stringify(_exhaustive)}`);
      }
    }
  }

  // The probe surfaced a real, expected finding (issue #22): `keyframe`
  // and `simplifyChannel` emit an IDENTICAL raw op stream
  // `[setParam('keyframes', …)]`. Classification: this is a LEGITIMATE
  // same-shape-different-domain case, NOT a true redundancy, and it is
  // structurally different from the #60 (clearChannel/deleteKeyframe)
  // collapse:
  //
  //   - #60: identical CONTRACT signature (same preserves AND same
  //     lossy) AND identical op-shape → genuinely the same destructive
  //     op at two scales → correctly parameterized into one Mutator.
  //
  //   - #22 here: the op stream is identical only because a channel's
  //     entire `keyframes` array is a single value-typed param, so
  //     EVERY channel edit is one `setParam('keyframes', …)`. The op
  //     vocabulary physically cannot carry the distinction. But the
  //     CONTRACT signatures already differ honestly and load-bearingly:
  //     `keyframe` preserves animation-shape + keyframe-density with no
  //     lossy (append/replace one sample); `simplifyChannel` drops
  //     keyframe-density and carries lossy:['keyframe-density'] (RDP
  //     reduction). Different operations, same mechanical op token.
  //
  // Resolution per the issue's OWN caveat ("the test must group by node
  // type or accept a per-type signature"): the probe signature carries
  // the op-shape AS PRIMARY signal and APPENDS the same honest
  // discriminator the contract-signature V14 already uses (sorted
  // preserves + sorted lossy kinds). This is the inverse of the H36
  // trap: H36 was REMOVING a real discriminator to go green; here we
  // ADD the already-established honest discriminator so the deeper
  // probe stops false-positiving on a pair the shallower check already
  // separates correctly. The probe stays genuine — two Mutators with
  // identical op-shape AND identical contract discriminator still
  // collide here, which IS the real #60-class redundancy finding.
  function contractDiscriminator(m: MutatorDefinition<unknown>): unknown {
    return {
      preserves: [...m.contract.preserves].sort(),
      lossyKinds: [...(m.contract.lossy ?? []).map((l) => l.kind)].sort(),
    };
  }

  function shapeSignature(ops: Op[], m: MutatorDefinition<unknown>): string {
    return JSON.stringify({
      ops: ops.map(opShape),
      contract: contractDiscriminator(m),
    });
  }

  it('completeness guard: every registered Mutator has a probe-table entry', () => {
    // The H36 lesson, applied to the probe itself: a Mutator added
    // without a probe entry would make this deeper V14 check blind to
    // it — exactly like the registration-membership guard #60 added for
    // the contract-signature loop. New Mutator without a probe entry →
    // CI fails here.
    registerAllMutators();
    const registered = listMutators()
      .map((m) => m.name)
      .sort();
    const probed = Object.keys(PROBE_TABLE).sort();
    expect(probed).toEqual(registered);
  });

  it('no two Mutators emit an identical Op-shape signature on a probe scene', () => {
    registerAllMutators();
    const seen = new Map<string, string>();

    for (const [name, entry] of Object.entries(PROBE_TABLE)) {
      const scene = entry.build();
      const result: MutatorValidationResult = validatePlan(
        entry.mutator,
        entry.spec,
        scene,
        `probe:${name}`,
      );

      // A probe spec that gate-rejects is a BROKEN probe, not a pass —
      // fail loudly with the rejection so the table gets fixed, never
      // skip (skipping is how a probe goes blind).
      expect(
        result.ok,
        `Probe spec for "${name}" was gate-rejected — broken probe, fix the ` +
          `probe table entry. ` +
          (result.ok ? '' : `gate ${result.gate} (${result.label}): ${result.reason}`),
      ).toBe(true);
      if (!result.ok) continue;

      const sig = shapeSignature(result.ops, entry.mutator);
      const prior = seen.get(sig);
      // On collision: BOTH names + the shared signature (mirrors the
      // contract-signature V14 message style). A collision here means
      // the two Mutators emit the same op-shape AND carry the same
      // honest contract discriminator — i.e. the real #60-class
      // parameterization-vs-fork finding. Do NOT tune the reducer to
      // hide it; surface it for the orchestrator to classify.
      expect(
        prior,
        `Mutators "${name}" and "${prior}" emit an identical Op-shape ` +
          `signature AND share the same contract discriminator on their ` +
          `probe scenes: ${sig}. This is a genuine parameterization-vs-fork ` +
          `finding (issue #22 / the #60 pattern) — the op stream AND the ` +
          `honest preserves/lossy discriminator both match. Investigate ` +
          `(parameterize, like removeKeyframes did) before silencing.`,
      ).toBeUndefined();
      seen.set(sig, name);
    }
  });
});
