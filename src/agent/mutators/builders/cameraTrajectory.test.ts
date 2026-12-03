// #774 — a named shot arrives wired and aimed, and a second request re-points it.
//
// The properties here are the ones the A3 audit and trial said decide whether this is a
// shot or a spline. Each has its LOSING alternative present, so no constant answer
// satisfies the file.

import { describe, expect, it } from 'vitest';
import { cameraTrajectoryMutator } from './cameraTrajectory';
import { resolveCameraPoseAt } from '../../../app/activeCamera';
import { applyOp as committedApplyOp } from '../../../test-utils/committedApplyOp';
import { applyOp } from '../../../core/dag/ops';
import { buildDefaultDagState } from '../../../core/project/default';
import { registerAllNodes } from '../../../nodes/registerAll';
import type { DagState } from '../../../core/dag/state';
import type { Op } from '../../../core/dag/types';
import { chainFollowUpOps, readChain } from '../../../core/dag/chainEdit';

type AddNodeOp = {
  type: 'addNode';
  nodeId: string;
  nodeType: string;
  params: Record<string, unknown>;
};
type ConnectOp = {
  type: 'connect';
  from: { node: string; socket: string };
  to: { node: string; socket: string };
};
type SetParamOp = { type: 'setParam'; nodeId: string; paramPath: string; value: unknown };

const PATH: [number, number, number][] = [
  [4, 2, 3],
  [0, 2, 5],
  [-4, 2, 3],
];

/** The default project: a camera (split Object + CameraData), a light, a cube, a Scene. */
function scene(): DagState {
  registerAllNodes();
  return buildDefaultDagState();
}

function cameraId(state: DagState): string {
  const id = Object.keys(state.nodes).find(
    (k) =>
      state.nodes[k].type === 'Object' &&
      (state.nodes[k].params as { name?: string }).name?.toLowerCase().includes('camera'),
  );
  return id ?? 'n_camera';
}

function run(state: DagState, spec: Record<string, unknown>): Op[] {
  const parsed = cameraTrajectoryMutator.spec.parse(spec);
  const pre = cameraTrajectoryMutator.preconditions(parsed, {} as never, state);
  expect(pre.ok, `preconditions refused: ${pre.ok ? '' : pre.reason}`).toBe(true);
  return cameraTrajectoryMutator.build(parsed, {} as never, state);
}

function apply(state: DagState, ops: Op[]): DagState {
  let s = state;
  for (const op of ops) s = applyOp(s, op).next;
  return s;
}

describe('#774 — a prompt becomes a wired, aimed camera trajectory', () => {
  it('#1791 — the camera draws ON the points: its own position is cleared, not added to them', () => {
    const s0 = scene();
    const cam = cameraId(s0);
    // The default camera stands away from the origin, so an own position left in place shows.
    expect((s0.nodes[cam].params as { position?: unknown }).position).not.toEqual([0, 0, 0]);
    // Applied as the store commits them, so the new Follow Path joins the camera's chain (#1811).
    let s1 = s0;
    for (const op of run(s0, { cameraId: cam, subjectId: 'n_box', points: PATH }))
      s1 = committedApplyOp(s1, op).next;
    expect(s1.nodes[cam].inputs.constraints).toBeDefined();
    const at = resolveCameraPoseAt(s1, cam, 0).position;
    PATH[0].forEach((v, i) => expect(at[i], `start [${i}]`).toBeCloseTo(v, 6));
  });

  it('mints the path, wires it into the scene, and puts BOTH bands on the camera', () => {
    const s0 = scene();
    const cam = cameraId(s0);
    const ops = run(s0, { cameraId: cam, subjectId: 'n_box', points: PATH, name: 'arc' });
    const s1 = apply(s0, ops);

    const added = ops.filter((o): o is AddNodeOp => o.type === 'addNode');
    const byType = (t: string) => added.find((o) => o.nodeType === t);
    expect(byType('CurveData'), 'no curve was minted').toBeDefined();
    expect(byType('Object'), 'the curve has no Object to pose it').toBeDefined();
    // #1686 — the path is named for the shot, where an Object keeps its name (it was dropped).
    expect(s1.nodes[byType('Object')!.nodeId].meta?.name).toBe('arc path');
    expect(byType('FollowPath'), 'the camera was given no path to travel').toBeDefined();
    expect(
      byType('TrackTo'),
      'the camera was given nothing to aim at — that is a spline, not a shot',
    ).toBeDefined();

    // The curve is IN THE SCENE, which is what makes its points draggable — and
    // dragging a point is the whole discriminating observation of this phase.
    const sceneNode = s1.outputs.scene!.node;
    const intoScene = ops.find(
      (o): o is ConnectOp =>
        o.type === 'connect' &&
        o.to.node === sceneNode &&
        o.to.socket === 'children' &&
        o.from.node === byType('Object')!.nodeId,
    );
    expect(
      intoScene,
      'the path is not wired into the scene, so nobody can see or grab it',
    ).toBeDefined();

    // Both constraints name the CAMERA as their target, and the follow names the curve.
    expect((byType('FollowPath')!.params as { target: string }).target).toBe(cam);
    expect((byType('FollowPath')!.params as { curve: string }).curve).toBe(
      byType('Object')!.nodeId,
    );
    expect((byType('TrackTo')!.params as { target: string }).target).toBe(cam);
    expect((byType('TrackTo')!.params as { aimNode: string }).aimNode).toBe('n_box');
  });

  it('puts the points in verbatim and the curve Object at the ORIGIN, so world stays world', () => {
    // The doubling this prevents: CurveData.points are LOCAL to the owning Object,
    // and a model told "the subject is at [3,0,-4]" emits world points. If the
    // Object were placed anywhere else the two readings would compose.
    const s0 = scene();
    const ops = run(s0, { cameraId: cameraId(s0), subjectId: 'n_box', points: PATH });
    const added = ops.filter((o): o is AddNodeOp => o.type === 'addNode');
    const data = added.find((o) => o.nodeType === 'CurveData')!;
    const obj = added.find((o) => o.nodeType === 'Object')!;

    expect((data.params.points as { co: number[] }[]).map((p) => p.co)).toEqual(PATH);
    expect(obj.params.position, 'the curve Object must sit at the origin').toEqual([0, 0, 0]);
    expect(obj.params.rotation).toEqual([0, 0, 0]);
    expect(obj.params.scale).toEqual([1, 1, 1]);
    // Every point carries a stable id, or a later drag/undo cannot refer to one.
    const ids = (data.params.points as { id: string }[]).map((p) => p.id);
    expect(new Set(ids).size, 'point ids must be unique').toBe(PATH.length);
  });

  it('a SECOND shot re-points the constraints it already has instead of stacking a rival', () => {
    // Two Follow-Paths on one camera both write the POSITION band; the fold is
    // last-writer-wins up the chain and the loser still renders in the panel — a
    // displayed-≠-rendered split authored by a road that looked like it worked.
    const s0 = scene();
    const cam = cameraId(s0);
    const s1 = apply(s0, run(s0, { cameraId: cam, subjectId: 'n_box', points: PATH, name: 'arc' }));

    const second: [number, number, number][] = [
      [0, 1, 8],
      [0, 1, 2],
    ];
    const ops2 = run(s1, { cameraId: cam, subjectId: 'n_box', points: second, name: 'dolly' });
    const s2 = apply(s1, ops2);

    // On the camera: the default project's sun carries a Track-To of its own (#1765).
    const count = (st: DagState, t: string) =>
      Object.values(st.nodes).filter(
        (n) => n.type === t && (n.params as { target?: string }).target === cam,
      ).length;
    expect(count(s2, 'FollowPath'), 'a second call stacked a rival Follow-Path').toBe(1);
    expect(count(s2, 'TrackTo'), 'a second call stacked a rival Track-To').toBe(1);
    // ...and it is the NEW curve the surviving constraint follows.
    const newObj = ops2
      .filter((o): o is AddNodeOp => o.type === 'addNode')
      .find((o) => o.nodeType === 'Object')!;
    const follow = Object.values(s2.nodes).find((n) => n.type === 'FollowPath')!;
    expect((follow.params as { curve: string }).curve).toBe(newObj.nodeId);
    // The superseded curve is still there — visible and deletable, not removed
    // underneath a director who may want it back.
    const curves = Object.values(s2.nodes).filter((n) => n.type === 'CurveData').length;
    expect(curves, 'the first path was destroyed rather than superseded').toBe(2);
    // The re-point is a setParam, not an addNode: this is the mechanism, asserted.
    expect(
      ops2.some((o): o is SetParamOp => o.type === 'setParam' && o.paramPath === 'curve'),
    ).toBe(true);
  });

  // #1404 — WHICH constraint a second shot re-points. This used to be the first by sorted id,
  // muted included, while `mutator.constrain` re-pointed the top live one. The ids below sort
  // the WRONG member first on purpose, so the old rule reds.
  describe('#1404 — it re-points the constraint the fold lets win', () => {
    /** Track-Tos on the camera, bottom first: each joins the top of its chain (#1811). */
    const withAims = (aims: { id: string; mute?: boolean }[]): DagState => {
      let s = scene();
      for (const a of aims)
        s = committedApplyOp(s, {
          type: 'addNode',
          nodeId: a.id,
          nodeType: 'TrackTo',
          params: {
            target: cameraId(s),
            aimNode: 'n_light',
            mute: a.mute ?? false,
          },
        }).next;
      return s;
    };
    const aimed = (ops: Op[]) =>
      ops
        .filter((o): o is SetParamOp => o.type === 'setParam' && o.paramPath === 'aimNode')
        .map((o) => o.nodeId);

    it('a MUTED Track-To ON TOP of a live one: the live one is re-aimed', () => {
      // Muted on top, so "the top of the stack" alone would pick it: only skipping muted
      // members gets this right.
      const s = withAims([{ id: 'z_aim_live' }, { id: 'a_aim_muted', mute: true }]);
      const ops = run(s, { cameraId: cameraId(s), subjectId: 'n_box', points: PATH });
      expect(aimed(ops)).toEqual(['z_aim_live']);
    });

    it('two LIVE Track-Tos: the top of the stack is re-aimed, not the one that loses the fold', () => {
      const s = withAims([{ id: 'a_aim_bottom' }, { id: 'z_aim_top' }]);
      const ops = run(s, { cameraId: cameraId(s), subjectId: 'n_box', points: PATH });
      expect(aimed(ops)).toEqual(['z_aim_top']);
    });

    it('only a MUTED Track-To: a live one is added rather than re-aiming the bypassed one', () => {
      const s = withAims([{ id: 'a_aim_muted', mute: true }]);
      const ops = run(s, { cameraId: cameraId(s), subjectId: 'n_box', points: PATH });
      expect(aimed(ops)).toEqual([]);
      expect(ops.some((o) => o.type === 'addNode' && (o as AddNodeOp).nodeType === 'TrackTo')).toBe(
        true,
      );
    });
  });

  it('refuses a camera with nothing to aim at, and a subject that is the camera', () => {
    const s0 = scene();
    const cam = cameraId(s0);
    const check = (spec: Record<string, unknown>) => {
      const parsed = cameraTrajectoryMutator.spec.parse(spec);
      return cameraTrajectoryMutator.preconditions(parsed, {} as never, s0);
    };
    // The unrepresentable state: a camera riding a path aiming nowhere.
    const noAim = check({ cameraId: cam, points: PATH });
    expect(noAim.ok).toBe(false);
    expect(noAim.ok === false && noAim.reason).toMatch(/aim/i);
    // Both given: Track-To reads aimNode and ignores aimPoint, so accepting both
    // would silently discard one.
    const both = check({ cameraId: cam, points: PATH, subjectId: 'n_box', aimPoint: [0, 0, 0] });
    expect(both.ok).toBe(false);
    // Aiming at itself derives a rotation from its own world.
    const selfAim = check({ cameraId: cam, points: PATH, subjectId: cam });
    expect(selfAim.ok).toBe(false);
    // A missing subject is named rather than silently dropped.
    expect(check({ cameraId: cam, points: PATH, subjectId: 'nope' }).ok).toBe(false);
    // ...and the LOSING alternative: the well-formed spec is accepted, or every
    // row above would pass against a mutator that refuses everything.
    expect(check({ cameraId: cam, points: PATH, subjectId: 'n_box' }).ok).toBe(true);
    expect(check({ cameraId: cam, points: PATH, aimPoint: [0, 1, 0] }).ok).toBe(true);
  });

  it('refuses a target that is not a camera, by possession rather than by type', () => {
    const s0 = scene();
    // `n_box` is an Object, exactly as a split camera is — so a `node.type` test
    // could not tell them apart, and `isCameraNode` reaches for the CameraData.
    const parsed = cameraTrajectoryMutator.spec.parse({
      cameraId: 'n_box',
      subjectId: 'n_light',
      points: PATH,
    });
    const res = cameraTrajectoryMutator.preconditions(parsed, {} as never, s0);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.reason).toMatch(/CameraData|camera/i);
  });

  it('puts the path below an aim the camera already carries, so it aims from the path', () => {
    const s0 = scene();
    const cam = cameraId(s0);
    // An unrelated constraint already on the camera, wired on as a commit wires it: the batch, then
    // what the commit owes the chains, once (`store.ts`).
    const commit = (st: DagState, ops: Op[]) => {
      const next = apply(st, ops);
      return apply(next, chainFollowUpOps(st, next));
    };
    const s1 = commit(s0, [
      {
        type: 'addNode',
        nodeId: 'existing_aim',
        nodeType: 'TrackTo',
        params: { target: cam, aimNode: 'n_box' },
      } as Op,
    ]);
    const ops = run(s1, { cameraId: cam, aimPoint: [0, 0, 0], points: PATH });
    const follow = ops
      .filter((o): o is AddNodeOp => o.type === 'addNode')
      .find((o) => o.nodeType === 'FollowPath')!;
    // #1811 — wired there by the builder, under the aim: the only road that lands a path below an
    // aim; every other lands on top, as Blender does.
    expect(readChain(commit(s1, ops), cam)!.steps.map((step) => step.id)).toEqual([
      follow.nodeId,
      'existing_aim',
    ]);
    // ...and the Track-To already there was RE-POINTED rather than duplicated.
    expect(
      ops.filter((o) => o.type === 'addNode' && (o as AddNodeOp).nodeType === 'TrackTo'),
    ).toHaveLength(0);
  });
});
