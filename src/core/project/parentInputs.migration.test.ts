// #1824 — v27 → v28: a child names its parent. The gate: every node is drawn exactly where it was
// drawn before the step, at every time sampled, for fixtures covering each case the step handles,
// and the tree has the same parent → child relations. Saved files from older formats run the same
// gate in parentInputs.oldFiles.migration.test.ts.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetRegistryForTests, applyOp, type DagState } from '../dag';
import { registerAllNodes } from '../../nodes/registerAll';
import { buildDefaultDagState } from './default';
import {
  PARENT_INPUTS_FORMAT,
  migrateChildrenToParentInputs,
  migrateProjectFormat,
} from './migrations';
import { PROJECT_FORMAT_VERSION } from './schema';
import { hierarchyEdgesOf } from '../../app/sceneHierarchy';
import { isInScene } from '../../app/sceneMembership';
import { resolveWorldTransform } from '../../app/resolveWorldTransform';
import { worldParentOf } from '../dag/worldChildren';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** An op, or a step written straight into the node table: what `connect` now refuses (a child
 *  with a parent input wired into a group's list) is what a saved v27 file holds. */
type Step = object | ((s: DagState) => DagState);
const run = (s: DagState, ops: Step[]) => {
  for (const op of ops) s = typeof op === 'function' ? op(s) : applyOp(s, op as never).next;
  return s;
};
const migrate = (s: DagState): DagState => {
  const out = migrateChildrenToParentInputs({
    formatVersion: PARENT_INPUTS_FORMAT - 1,
    state: s,
  }) as {
    formatVersion: number;
    state: DagState;
  };
  expect(out.formatVersion).toBe(PARENT_INPUTS_FORMAT);
  return out.state;
};
const TIMES = [0, 0.5, 1, 2];
const ctxAt = (seconds: number) => ({
  time: { frame: Math.round(seconds * 60), seconds, normalized: 0 },
});

/** Every node's world at every sampled time, and its scene membership, keyed by id. */
function drawn(s: DagState): Map<string, { worlds: number[][]; inScene: boolean }> {
  const out = new Map<string, { worlds: number[][]; inScene: boolean }>();
  for (const id of Object.keys(s.nodes)) {
    const worlds: number[][] = [];
    for (const t of TIMES) {
      let w: number[] | null = null;
      try {
        w = resolveWorldTransform(s, id, ctxAt(t))?.matrix ?? null;
      } catch {
        w = null;
      }
      if (w) worlds.push(w);
    }
    out.set(id, { worlds, inScene: isInScene(s, id) });
  }
  return out;
}

/** The tree as a set of "parent>child" strings, order aside. */
const edges = (s: DagState) => new Set(hierarchyEdgesOf(s).map((e) => `${e.parent}>${e.child}`));

function expectSameDrawing(before: DagState, after: DagState): number {
  const a = drawn(before);
  const b = drawn(after);
  let compared = 0;
  for (const [id, was] of a) {
    const now = b.get(id)!;
    expect(now.inScene, `${id} in scene`).toBe(was.inScene);
    expect(now.worlds.length, `${id} worlds`).toBe(was.worlds.length);
    was.worlds.forEach((m, k) =>
      m.forEach((v, i) => expect(now.worlds[k][i], `${id} @${TIMES[k]}s [${i}]`).toBeCloseTo(v, 6)),
    );
    compared += was.worlds.length;
  }
  expect(edges(after)).toEqual(edges(before));
  return compared;
}

const group = (id: string, holder: string): Step[] => [
  {
    type: 'addNode',
    nodeId: id,
    nodeType: 'Group',
    params: { position: [1, 2, 0], rotation: [0, 30, 10] },
  },
  into(id, holder),
];
const unscene = (id: string) => ({
  type: 'disconnect',
  from: { node: id, socket: 'out' },
  to: { node: 'n_scene', socket: 'children' },
});
/** `child` wired into `holder`'s `children` list, as v27 wrote it. */
function into(child: string, holder: string): Step {
  return (s: DagState): DagState => {
    const h = s.nodes[holder];
    const prior = h.inputs.children;
    const list = Array.isArray(prior) ? prior : prior ? [prior] : [];
    return {
      ...s,
      nodes: {
        ...s.nodes,
        [holder]: {
          ...h,
          inputs: { ...h.inputs, children: [...list, { node: child, socket: 'out' }] },
        },
      },
    };
  };
}

type Ref = { node: string; socket: string };
/** `holder`'s `socket` set to `value`, written straight into the table as a saved file holds it. */
function wire(holder: string, socket: string, value: Ref | Ref[]): Step {
  return (s: DagState): DagState => {
    const h = s.nodes[holder];
    return {
      ...s,
      nodes: { ...s.nodes, [holder]: { ...h, inputs: { ...h.inputs, [socket]: value } } },
    };
  };
}

/** The scene's camera, lights and light rig are untouched by the step. */
function expectSceneWiresKept(before: DagState, after: DagState) {
  for (const socket of ['camera', 'lights', 'lightRig', 'collections'])
    expect(after.nodes.n_scene.inputs[socket], socket).toEqual(before.nodes.n_scene.inputs[socket]);
}

describe('v27 → v28: a child names its parent (#1824)', () => {
  it('the format is the conversion’s, one step on from v27', () => {
    expect(PROJECT_FORMAT_VERSION).toBeGreaterThanOrEqual(PARENT_INPUTS_FORMAT);
    const out = migrateProjectFormat({
      formatVersion: PARENT_INPUTS_FORMAT - 1,
      state: { nodes: {} },
    }) as {
      formatVersion: number;
    };
    expect(out.formatVersion).toBe(PROJECT_FORMAT_VERSION);
  });

  it('an Object, a Group and a Null in a group move onto their parent input, drawn where they were', () => {
    let s = run(buildDefaultDagState(), [
      ...group('G', 'n_scene'),
      ...group('G2', 'G'),
      unscene('n_box'),
      into('n_box', 'G'),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: { position: [0, 0, 3] } },
      into('N', 'G2'),
      {
        type: 'addNode',
        nodeId: 'k',
        nodeType: 'KeyframeChannelVec3',
        params: {
          name: 'rotation',
          target: 'G',
          paramPath: 'rotation',
          keyframes: [
            { time: 0, value: [0, 30, 10], easing: 'linear' },
            { time: 2, value: [0, 210, 10], easing: 'linear' },
          ],
        },
      },
    ]);
    s = run(s, [{ type: 'setParam', nodeId: 'n_box', paramPath: 'position', value: [2, 0, 1] }]);
    const after = migrate(s);
    expect(worldParentOf(after, 'G2')).toBe('G');
    expect(worldParentOf(after, 'n_box')).toBe('G');
    expect(worldParentOf(after, 'N')).toBe('G2');
    expect(after.nodes.G.inputs.children).toBeUndefined();
    expect(after.nodes.G2.inputs.children).toBeUndefined();
    // The top of the tree stays on the scene's list.
    expect(after.nodes.n_scene.inputs.children).toContainEqual({ node: 'G', socket: 'out' });
    expect(worldParentOf(after, 'G')).toBeNull();
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
  });

  it('an Object holding an Object converts the same way', () => {
    const s = run(buildDefaultDagState(), [
      { type: 'setParam', nodeId: 'n_box', paramPath: 'position', value: [1, 1, 0] },
      { type: 'setParam', nodeId: 'n_box', paramPath: 'scale', value: [2, 1, 1] },
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: { position: [0, 1, 0] } },
      into('N', 'n_box'),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'N')).toBe('n_box');
    expectSameDrawing(s, after);
  });

  it('a child that cannot take a parent input stays wired in the list', () => {
    const s = run(buildDefaultDagState(), [
      ...group('G', 'n_scene'),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: {} },
      into('N', 'G'),
      { type: 'addNode', nodeId: 'T', nodeType: 'Transform', params: {} },
      into('T', 'G'),
    ]);
    const after = migrate(s);
    expect(after.nodes.G.inputs.children).toEqual([{ node: 'T', socket: 'out' }]);
    expect(worldParentOf(after, 'N')).toBe('G');
    expectSameDrawing(s, after);
  });

  it('a node in two lists keeps its second wire, so it is still drawn in both places, and says so', () => {
    const warn = console.warn as unknown as ReturnType<typeof vi.fn>;
    const s = run(buildDefaultDagState(), [
      ...group('A', 'n_scene'),
      ...group('B', 'n_scene'),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: { position: [0, 1, 0] } },
      into('N', 'A'),
      into('N', 'B'),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'N')).toBe('A');
    expect(after.nodes.B.inputs.children).toEqual([{ node: 'N', socket: 'out' }]);
    expect(edges(after)).toEqual(edges(s));
    expect(warn.mock.calls.flat().join(' ')).toMatch(/more than one parent.*\bN\b/);
  });

  it('a child already reading another object’s world is re-pointed at the one that drew it, and says so', () => {
    const warn = console.warn as unknown as ReturnType<typeof vi.fn>;
    const s = run(buildDefaultDagState(), [
      ...group('A', 'n_scene'),
      ...group('B', 'n_scene'),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: {} },
      into('N', 'A'),
    ]);
    // Written as a saved v27 file could hold it: the parent input wired by hand to another object.
    const raw = {
      ...s,
      nodes: {
        ...s.nodes,
        N: { ...s.nodes.N, inputs: { parent: { node: 'B', socket: 'world' } } },
      },
    };
    const after = migrate(raw);
    expect(worldParentOf(after, 'N')).toBe('A');
    expect(after.nodes.A.inputs.children).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/now reads the one that drew them: N/);
  });

  it('is idempotent: a converted graph converts to itself', () => {
    const s = run(buildDefaultDagState(), [
      ...group('G', 'n_scene'),
      unscene('n_box'),
      into('n_box', 'G'),
    ]);
    const once = migrate(s);
    expect(migrate(once).nodes).toEqual(once.nodes);
  });

  it('a group under a wrapper parent: its child joins the list that holds the wrapper', () => {
    const s = run(buildDefaultDagState(), [
      { type: 'addNode', nodeId: 'G', nodeType: 'Group', params: { position: [1, 0, 2] } },
      { type: 'addNode', nodeId: 'T', nodeType: 'Transform', params: {} },
      { type: 'addNode', nodeId: 'M', nodeType: 'MaterialOverride', params: {} },
      wire('T', 'target', { node: 'G', socket: 'out' }),
      wire('M', 'target', { node: 'T', socket: 'out' }),
      into('M', 'n_scene'),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: { position: [0, 1, 0] } },
      into('N', 'G'),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'N')).toBe('G');
    expect(after.nodes.T.inputs.target).toEqual({ node: 'G', socket: 'out' });
    expect(after.nodes.M.inputs.target).toEqual({ node: 'T', socket: 'out' });
    expect(after.nodes.n_scene.inputs.children).toContainEqual({ node: 'N', socket: 'out' });
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
    expectSceneWiresKept(s, after);
  });

  it('a light in a group stays in its light rig, and the scene keeps the rig', () => {
    const s = run(buildDefaultDagState(), [
      ...group('G', 'n_scene'),
      into('n_light', 'G'),
      { type: 'addNode', nodeId: 'R', nodeType: 'LightRig', params: {} },
      wire('R', 'lights', [{ node: 'n_light', socket: 'out' }]),
      wire('n_scene', 'lightRig', { node: 'R', socket: 'out' }),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'n_light')).toBe('G');
    expect(after.nodes.R.inputs.lights).toEqual([{ node: 'n_light', socket: 'out' }]);
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
    expectSceneWiresKept(s, after);
  });

  it('a camera nested in a group is drawn where it was and stays the scene’s camera', () => {
    const s = run(buildDefaultDagState(), [
      ...group('G', 'n_scene'),
      ...group('G2', 'G'),
      { type: 'setParam', nodeId: 'n_camera', paramPath: 'position', value: [0, 2, 6] },
      into('n_camera', 'G2'),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'n_camera')).toBe('G2');
    expect(worldParentOf(after, 'G2')).toBe('G');
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
    expectSceneWiresKept(s, after);
  });

  it('a child of a group in two collections joins both, and the scene holds the same objects', () => {
    const s = run(buildDefaultDagState(), [
      { type: 'addNode', nodeId: 'G', nodeType: 'Group', params: { position: [1, 2, 0] } },
      { type: 'addNode', nodeId: 'C1', nodeType: 'Collection', params: {} },
      { type: 'addNode', nodeId: 'C2', nodeType: 'Collection', params: {} },
      wire('C1', 'members', [{ node: 'G', socket: 'out' }]),
      wire('C2', 'members', [{ node: 'G', socket: 'out' }]),
      wire('n_scene', 'collections', [
        { node: 'C1', socket: 'out' },
        { node: 'C2', socket: 'out' },
      ]),
      { type: 'addNode', nodeId: 'N', nodeType: 'Null', params: { position: [0, 0, 1] } },
      into('N', 'G'),
    ]);
    const after = migrate(s);
    expect(worldParentOf(after, 'N')).toBe('G');
    for (const c of ['C1', 'C2'])
      expect(after.nodes[c].inputs.members, c).toEqual([
        { node: 'G', socket: 'out' },
        { node: 'N', socket: 'out' },
      ]);
    // In no list before the step that it was not drawn from, and in none it is not now.
    expect(after.nodes.n_scene.inputs.children).not.toContainEqual({ node: 'N', socket: 'out' });
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
    expectSceneWiresKept(s, after);
  });
});

/** A file saved by the app before v28, stepped up to just before the conversion. */
function savedAtV27(file: string): DagState {
  const raw = JSON.parse(readFileSync(`src/core/project/__fixtures__/${file}`, 'utf8'));
  const out = migrateProjectFormat(raw, PARENT_INPUTS_FORMAT - 1) as {
    formatVersion: number;
    state: DagState;
  };
  expect(out.formatVersion).toBe(PARENT_INPUTS_FORMAT - 1);
  return out.state;
}

describe('v27 → v28 on files the app saved before it (#1824)', () => {
  // How many nodes the step rewrites in each, so a file that stops exercising it is noticed. The
  // bundled examples are built in the current format, hold no `children` wires, and so are not here.
  it.each([
    ['polymesh-v1-project.json', 5],
    ['pre-ns1-project.json', 0],
    ['material-layers-v13-project.json', 0],
  ])('%s is drawn the same before and after', (file, changes) => {
    const s = savedAtV27(file);
    const after = migrate(s);
    const changed = Object.keys(after.nodes).filter(
      (id) => JSON.stringify(after.nodes[id]) !== JSON.stringify(s.nodes[id]),
    );
    expect(changed.length).toBe(changes);
    expect(expectSameDrawing(s, after)).toBeGreaterThan(0);
  });
});
