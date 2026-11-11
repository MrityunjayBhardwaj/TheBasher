// CameraLookAtTarget — unit tests for the two decisions the dropdown makes
// (`lookAtTargetOptions` + `bindLookAtTargetOps`).
//
// The React shell is exercised by Playwright e2e — this project has no React Testing
// Library and new external deps are forbidden, so the decisions are tested directly.
// That split is not a convenience here: #387 makes this control span BOTH halves of a
// split camera, and both failure modes it introduces are SILENT. A Track-To authored
// against the lens half is a valid, saved, correctly-displayed constraint that no road
// reads; a self-exclusion against the lens half leaves the camera's own Object sitting
// in its own aim-target list. Neither raises an error, and the first is invisible in
// every surface except the viewport.
//
// REF: src/app/CameraLookAtTarget.tsx, src/app/nodeConstraints.ts (the stack the aim
//      resolver reads), src/app/activeCamera.ts (which enumerates constraints for the
//      OBJECT); #247 / #317 / #387.

import { beforeAll, describe, expect, it } from 'vitest';
import { emptyDagState, type DagState } from '../core/dag';
import { applyOp } from '../test-utils/committedApplyOp';
import { registerAllNodes } from '../nodes/registerAll';
import { splitOps } from '../test-utils/splitKinds';
import { bindLookAtTargetOps, lookAtTargetOptions } from './CameraLookAtTarget';
import { makeSplitCube } from '../test-utils/splitCube';
import { resolveEvaluatedTransform } from './resolveEvaluatedTransform';
import { resolveCameraPoseAt } from './activeCamera';
import { buildDefaultDagState } from '../core/project/default';
import { makeSplitCamera } from '../test-utils/splitCamera';
import * as THREE from 'three';

beforeAll(() => {
  registerAllNodes();
});

const CTX = { time: { frame: 0, seconds: 0, normalized: 0 } };

/** A split camera (`n_cam` Object posing `n_cam_data`) plus a targetable cube. The
 *  camera sits at a NON-default position so nothing here can coincide with a fallback. */
function buildScene(): DagState {
  let s = emptyDagState();
  for (const op of splitOps(
    'camera',
    { objectId: 'n_cam' },
    {
      // #1764 — no lens aim: focused √65 ahead, where the old lens look-at (0, 1, 0) sat.
      data: { fov: 28, focusDistance: Math.sqrt(65) },
      object: { position: [7, 1, -4] },
    },
  )) {
    s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
  }
  // The aim target is a split cube. `lookAtTargetOptions` keeps only nodes carrying a vec3
  // `position` (CameraLookAtTarget.tsx:81), and a BoxData carries none — so the option list
  // has to leave the data half out. With a fused mesh there was no second node for that
  // filter to reject, and the exclusion was untested.
  s = makeSplitCube(s, { objectId: 'n_cube', position: [2, 0, 0], size: [1, 1, 1] }).state;
  return s;
}

const IDS = { nodeId: 'n_cam_data', poseNodeId: 'n_cam' };

/** `buildScene`, its camera aimed at the cube through the dropdown. */
function aimedAtCube(): DagState {
  let s = buildScene();
  for (const op of bindLookAtTargetOps(s, IDS, 'n_cube', CTX).ops) {
    s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
  }
  return s;
}

describe('lookAtTargetOptions', () => {
  it('offers other positioned objects and excludes the camera’s OWN Object', () => {
    const opts = lookAtTargetOptions(buildScene().nodes, 'n_cam');
    expect(opts.map((o) => o.id)).toEqual(['n_cube']);
  });

  // The failure the two-ids seam creates. Excluding the LENS half excludes nothing the
  // list would have contained anyway (a CameraData has no `position`), so the camera's
  // own Object survives the filter and a director can aim a camera at itself.
  it('excluding the LENS half instead leaves the camera’s Object in its own list', () => {
    const opts = lookAtTargetOptions(buildScene().nodes, 'n_cam_data');
    expect(opts.map((o) => o.id)).toContain('n_cam');
  });
});

describe('bindLookAtTargetOps', () => {
  it('targets the OBJECT half — the node the aim resolver reads constraints for', () => {
    const { ops, atomic } = bindLookAtTargetOps(buildScene(), IDS, 'n_cube', CTX);
    expect(atomic).toBe(false);
    expect(ops).toHaveLength(1);
    const op = ops[0] as { type: string; nodeType: string; params: Record<string, unknown> };
    expect(op.type).toBe('addNode');
    expect(op.nodeType).toBe('TrackTo');
    // THE assertion. `target: 'n_cam_data'` would be a constraint nothing reads: saved,
    // displayed by this same dropdown, and ignored by every resolver.
    expect(op.params.target).toBe('n_cam');
    expect(op.params.aimNode).toBe('n_cube');
    // #1775 — the seed aim point is where the camera is drawn looking, resolved for the OBJECT
    // (resolved off the lens half it is a fallback pose's aim). This camera has no rotation, so
    // it looks down −Z from (7, 1, −4), at its aim distance √65; not at the origin, not at its
    // lens look-at (0, 1, 0), which no longer turns it.
    const seed = op.params.aimPoint as number[];
    [7, 1, -4 - Math.sqrt(65)].forEach((v, i) => expect(seed[i]).toBeCloseTo(v, 9));
    expect(op.params.aimSpace).toBe('world');
    // #1811 — no `order`: the commit wires the new aim onto the top of the camera's chain.
    expect('order' in op.params).toBe(false);
  });

  it('re-targets the existing winner rather than stacking a second constraint', () => {
    let s = buildScene();
    for (const op of bindLookAtTargetOps(s, IDS, 'n_cube', CTX).ops) {
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    }
    const again = bindLookAtTargetOps(s, IDS, 'n_cube', CTX);
    expect(again.atomic).toBe(true);
    expect(again.ops).toHaveLength(1);
    const op = again.ops[0] as { type: string; paramPath: string; value: unknown };
    expect(op.type).toBe('setParam');
    expect(op.paramPath).toBe('aimNode');
  });

  it('clear freezes the drawn orientation onto the OBJECT, then removes the constraint', () => {
    let s = buildScene();
    for (const op of bindLookAtTargetOps(s, IDS, 'n_cube', CTX).ops) {
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    }
    const { ops, label } = bindLookAtTargetOps(s, IDS, '', CTX);
    expect(label).toBe('clear look-at target');
    const freeze = ops.find((o) => o.type === 'setParam') as
      | { nodeId: string; paramPath: string; value: unknown }
      | undefined;
    expect(freeze).toBeDefined();
    // #1760 #1764 — the camera keeps looking where it looked through its own rotation, on the
    // Object; the lens holds no aim and is not written.
    expect(freeze!.nodeId).toBe('n_cam');
    expect(freeze!.paramPath).toBe('rotation');
    expect(ops.some((o) => o.type === 'setParam' && o.nodeId === 'n_cam_data')).toBe(false);
    expect(ops.some((o) => o.type === 'removeNode')).toBe(true);
  });

  // The other half of the same failure, and the one that makes the assertion above
  // load-bearing rather than decorative: the constraint is looked up for the POSE half,
  // so asking with the lens half finds nothing and "clear" emits NOTHING AT ALL — no
  // freeze, no removal. The dropdown snaps back to the still-aimed target with no error.
  it('collapsing both ids onto the LENS half makes clear a silent no-op', () => {
    let s = buildScene();
    for (const op of bindLookAtTargetOps(s, IDS, 'n_cube', CTX).ops) {
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    }
    const collapsed = { nodeId: 'n_cam_data', poseNodeId: 'n_cam_data' };
    expect(bindLookAtTargetOps(s, collapsed, '', CTX).ops).toEqual([]);
    // …while the correct pair does the work. Disjoint, on one state, in one test.
    expect(bindLookAtTargetOps(s, IDS, '', CTX).ops.length).toBeGreaterThan(0);
  });

  // #1772 — a keyed rotation, hidden while the Track-To aimed the camera, takes over the moment
  // the Track-To is gone: written as a plain param, the frozen rotation lost to its keys and the
  // camera jumped 29.7° here. It goes through the animated-edit road instead (a key with Auto-Key
  // on, a held edit with it off), which the shell runs.
  it('a keyed rotation: the frozen rotation is an animated edit, not a plain write', () => {
    let s = aimedAtCube();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'rot_keys',
      nodeType: 'KeyframeChannelVec3',
      params: {
        name: 'rotation',
        target: 'n_cam',
        paramPath: 'rotation',
        keyframes: [
          { time: 0, value: [0, 90, 0], easing: 'linear' },
          { time: 2, value: [0, 90, 0], easing: 'linear' },
        ],
      },
    } as Parameters<typeof applyOp>[1]).next;
    const drawn = resolveEvaluatedTransform(s, 'n_cam', CTX)!.rotation!;
    const { ops, animatedWrite } = bindLookAtTargetOps(s, IDS, '', CTX);
    expect(ops.some((o) => o.type === 'setParam' && o.paramPath === 'rotation')).toBe(false);
    expect(animatedWrite?.nodeId).toBe('n_cam');
    expect(animatedWrite?.paramPath).toBe('rotation');
    (animatedWrite!.value as number[]).forEach((v, i) => expect(v).toBeCloseTo(drawn[i], 9));
    // Written as the key at this frame, the camera looks where it looked.
    for (const op of ops) s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    s = applyOp(s, {
      type: 'setParam',
      nodeId: 'rot_keys',
      paramPath: 'keyframes',
      value: [
        { time: 0, value: animatedWrite!.value, easing: 'linear' },
        { time: 2, value: [0, 90, 0], easing: 'linear' },
      ],
    } as Parameters<typeof applyOp>[1]).next;
    const after = resolveEvaluatedTransform(s, 'n_cam', CTX)!.rotation!;
    after.forEach((v, i) => expect(v).toBeCloseTo(drawn[i], 6));
  });

  it('control: an unkeyed rotation is frozen in the one atomic clear', () => {
    const s = aimedAtCube();
    const { ops, animatedWrite } = bindLookAtTargetOps(s, IDS, '', CTX);
    expect(animatedWrite).toBeUndefined();
    expect(ops.some((o) => o.type === 'setParam' && o.paramPath === 'rotation')).toBe(true);
  });

  // #1775 — the new Track-To's fallback aim point (used once its target node is gone) is where
  // the camera is drawn looking, in its parent's space. It was the lens look-at — a parent-space
  // point — under the default world space, so a nested camera fell back 5 units off here.
  it('a nested camera falls back to where it looked when its target node is cleared', () => {
    let s = buildDefaultDagState();
    for (const op of [
      { type: 'addNode', nodeId: 'grp', nodeType: 'Group', params: { position: [5, 0, 0] } },
      {
        type: 'connect',
        from: { node: 'grp', socket: 'out' },
        to: { node: 'n_scene', socket: 'children' },
      },
    ])
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    s = makeSplitCamera(s, {
      objectId: 'cam',
      position: [0, 1, 6],
      lens: { lookAt: [0, 1, 0] },
      connectTo: { node: 'grp', socket: 'children' },
    }).state;
    const looked = resolveCameraPoseAt(s, 'cam', 0).lookAt;
    [5, 1, 0].forEach((v, i) => expect(looked[i]).toBeCloseTo(v, 9)); // the fixture: world (5,1,0)
    const { ops } = bindLookAtTargetOps(s, { nodeId: 'cam_data', poseNodeId: 'cam' }, 'n_box', CTX);
    for (const op of ops) s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    const tt = Object.values(s.nodes).find(
      (n) => n.type === 'TrackTo' && (n.params as { target: string }).target === 'cam',
    )!;
    expect((tt.params as { aimSpace: string }).aimSpace).toBe('world');
    // The target node goes (what deleting it does to the Track-To): the fallback point takes over.
    s = applyOp(s, {
      type: 'setParam',
      nodeId: tt.id,
      paramPath: 'aimNode',
      value: '',
    } as Parameters<typeof applyOp>[1]).next;
    const after = resolveCameraPoseAt(s, 'cam', 0).lookAt;
    [5, 1, 0].forEach((v, i) => expect(after[i]).toBeCloseTo(v, 6));
  });

  // The Track-To's space also picks which way is up (#1770): a new binding is world space, so a
  // camera in a tilted rig stays level, as a binding always has. A parent-space seed banked it
  // 30° with the rig here.
  it('a camera in a tilted rig stays level when bound', () => {
    let s = buildDefaultDagState();
    for (const op of [
      {
        type: 'addNode',
        nodeId: 'grp',
        nodeType: 'Group',
        params: { position: [0, 0, 6], rotation: [0, 0, 30] },
      },
      {
        type: 'connect',
        from: { node: 'grp', socket: 'out' },
        to: { node: 'n_scene', socket: 'children' },
      },
    ])
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    s = makeSplitCamera(s, {
      objectId: 'cam',
      position: [0, 1, 0],
      connectTo: { node: 'grp', socket: 'children' },
    }).state;
    for (const op of bindLookAtTargetOps(s, { nodeId: 'cam_data', poseNodeId: 'cam' }, 'n_box', CTX)
      .ops)
      s = applyOp(s, op as Parameters<typeof applyOp>[1]).next;
    const [x, y, z, w] = resolveCameraPoseAt(s, 'cam', 0).quaternion;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(x, y, z, w));
    expect(right.y).toBeCloseTo(0, 9); // a level horizon: the camera's right has no rise
  });

  // A camera is posed on the playhead (#1594); the dropdown's context is scene time. The scene
  // runs at half speed and the camera's position is keyed on the playhead, so the seed must be
  // read at playhead 2 s (where the camera is at x = 10), not at 1 s.
  it('the seed is read on the playhead, the clock the camera is posed on', () => {
    let s = buildScene();
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'scn',
      nodeType: 'Scene',
      params: { timeSpeed: 0.5 },
    } as Parameters<typeof applyOp>[1]).next;
    s = { ...s, outputs: { ...s.outputs, scene: { node: 'scn', socket: 'out' } } };
    s = applyOp(s, {
      type: 'addNode',
      nodeId: 'pos_keys',
      nodeType: 'KeyframeChannelVec3',
      params: {
        target: 'n_cam',
        paramPath: 'position',
        keyframes: [
          { time: 0, value: [0, 1, 6], easing: 'linear' },
          { time: 2, value: [10, 1, 6], easing: 'linear' },
        ],
      },
    } as Parameters<typeof applyOp>[1]).next;
    const sceneAt1 = { time: { frame: 60, seconds: 1, normalized: 0 } };
    const add = bindLookAtTargetOps(s, IDS, 'n_cube', sceneAt1).ops[0] as {
      params: { aimPoint: number[] };
    };
    const want = resolveCameraPoseAt(s, 'n_cam', 2).lookAt;
    expect(want[0]).toBeCloseTo(10, 9);
    add.params.aimPoint.forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
  });

  it('control: a top-level camera seeds the point it is drawn looking at', () => {
    const s = buildScene();
    const looked = resolveCameraPoseAt(s, 'n_cam', 0).lookAt;
    const add = bindLookAtTargetOps(s, IDS, 'n_cube', CTX).ops[0] as {
      params: { aimPoint: number[] };
    };
    add.params.aimPoint.forEach((v, i) => expect(v).toBeCloseTo(looked[i], 9));
  });

  it('clearing an unaimed camera emits nothing', () => {
    expect(bindLookAtTargetOps(buildScene(), IDS, '', CTX).ops).toEqual([]);
  });

  // #476 — a coexistence case lived here: "a FUSED camera (one id for both jobs) is
  // unchanged", asserting that the two-ids seam collapsed harmlessly when both ids named the
  // same node. Its premise was "until slice 7 flips creation, every camera in every project
  // is still fused". Slice 7 flipped and the fused types retired, so the one-id camera is not
  // a state any project can hold. Deleted rather than retargeted: pointing it at a split pair
  // would have made it a copy of the cases above. What it guarded — that a COLLAPSED pair
  // misbehaves — is still covered, by the lens-half collapse case above it, which asserts the
  // wrong collapse silently emits nothing.
});
