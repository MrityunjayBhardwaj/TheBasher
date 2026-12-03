// #1811 — a Track-To or Follow Path saved with an `order` loses it on load (format v33).
//
// Since v29 the wires order an object's constraint chain, and a new step joins on top. The field
// that said where a new one joined is gone from the schema, so a file saved at v32 holds a param
// today's nodes don't have, and every door that re-creates such a node (duplicate, paste, restore)
// refuses it. The v33 step takes it off, and nothing the scene draws changes: the wires stay.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDuplicateNodesOps } from '../../app/sceneNodeActions';
import { registerAllNodes } from '../../nodes/registerAll';
import { applyOps, __resetRegistryForTests, type DagState } from '../dag';
import { readChain } from '../dag/chainEdit';
import { MemoryStorage } from '../storage/MemoryStorage';
import { buildExampleProject } from './examples';
import { loadProject, projectPath } from './io';
import { CONSTRAINT_ORDER_RETIRED_FORMAT, migrateRetireConstraintOrder } from './migrations';
import { PROJECT_FORMAT_VERSION } from './schema';

type RawNode = { id: string; type: string; params: Record<string, unknown>; inputs?: object };
type RawProject = { formatVersion: number; id: string; state: { nodes: Record<string, RawNode> } };

const EXAMPLE = 'example_camera_path_ai_walk';
/** The `order` each step of the example held when it was saved at v32. */
const SAVED_ORDERS: Readonly<Record<string, number>> = {
  con_mujimtdw_xbv3: 0,
  con_mujimtdx_xifr: 1,
  n_camera_aim: -1,
  n_light_aim: 0,
};

/** The example as a v32 build saved it: each step still holding its `order`. */
async function storedV32Copy(): Promise<RawProject> {
  const p = JSON.parse(JSON.stringify(await buildExampleProject(EXAMPLE))) as RawProject;
  p.formatVersion = CONSTRAINT_ORDER_RETIRED_FORMAT - 1;
  for (const [id, order] of Object.entries(SAVED_ORDERS)) p.state.nodes[id].params.order = order;
  return p;
}

const node = (id: string, type: string, params: Record<string, unknown>): RawNode => ({
  id,
  type,
  params,
  inputs: {},
});
const raw = (nodes: RawNode[]) => ({
  formatVersion: CONSTRAINT_ORDER_RETIRED_FORMAT - 1,
  state: { nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) },
});
const nodesOf = (p: unknown) => (p as RawProject).state.nodes;

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('v32 → v33: a constraint step loses its order (#1811)', () => {
  it('the step is on the ladder, so a stored v32 copy reaches it', () => {
    expect(PROJECT_FORMAT_VERSION).toBeGreaterThanOrEqual(CONSTRAINT_ORDER_RETIRED_FORMAT);
  });

  it('the v32 copy gives every step of the example the order the v32 file saved (none is missed)', async () => {
    const copy = await storedV32Copy();
    const steps = Object.values(copy.state.nodes).filter(
      (n) => n.type === 'TrackTo' || n.type === 'FollowPath',
    );
    expect(steps.map((n) => n.id).sort()).toEqual(Object.keys(SAVED_ORDERS).sort());
  });

  it('a stored v32 copy loads with no order anywhere, its chains as they were, and duplicates', async () => {
    const storage = new MemoryStorage();
    const copy = await storedV32Copy();
    await storage.write(projectPath(copy.id), new TextEncoder().encode(JSON.stringify(copy)));
    const project = await loadProject(storage, copy.id);
    const state = project.state as unknown as DagState;

    for (const id of Object.keys(SAVED_ORDERS))
      expect('order' in (state.nodes[id].params as object), id).toBe(false);
    // Nothing else moved: every node, wires included, is what today's build of the example holds.
    const today = (await buildExampleProject(EXAMPLE)).state as unknown as DagState;
    expect(state.nodes).toEqual(today.nodes);
    expect(readChain(state, 'n_camera')!.steps.map((s) => s.id)).toEqual(
      readChain(today, 'n_camera')!.steps.map((s) => s.id),
    );

    // Shift+D on the camera: its whole chain comes across.
    const dup = buildDuplicateNodesOps(state, ['n_camera']);
    expect(dup).not.toBeNull();
    const next = applyOps(state, dup!.ops).next;
    expect(next.nodes[dup!.newRootIds[0]]?.type).toBe('Object');
  });

  it('the stored copy before this step is what the duplicate door refuses (the case is real)', async () => {
    const copy = await storedV32Copy();
    const state = copy.state as unknown as DagState;
    const dup = buildDuplicateNodesOps(state, ['n_camera']);
    expect(() => applyOps(state, dup!.ops)).toThrow(/has no field at order/);
  });

  it('a step loses its order and keeps its wires; an NLA track keeps its own order', () => {
    const tt = node('tt', 'TrackTo', { target: 'a', aimPoint: [1, 2, 3], order: 3 });
    tt.inputs = { in: { node: 'a_own', socket: 'world' } };
    const out = nodesOf(
      migrateRetireConstraintOrder(
        raw([
          tt,
          node('fp', 'FollowPath', { target: 'a', curve: 'c', order: -1 }),
          node('trk', 'Track', { name: 'Base', strips: [], order: 2 }),
        ]),
      ),
    );
    expect(out.tt.params).toEqual({ target: 'a', aimPoint: [1, 2, 3] });
    expect(out.tt.inputs).toEqual({ in: { node: 'a_own', socket: 'world' } });
    expect(out.fp.params).toEqual({ target: 'a', curve: 'c' });
    expect(out.trk.params.order).toBe(2);
  });

  it("keys and drivers on a step's order go (they moved nothing); one on a track's order stays", () => {
    const out = migrateRetireConstraintOrder(
      raw([
        node('tt', 'TrackTo', { target: 'a', order: 0 }),
        node('trk', 'Track', { name: 'Base', strips: [], order: 0 }),
        node('k_tt', 'KeyframeChannelNumber', { target: 'tt', paramPath: 'order', keyframes: [] }),
        node('d_tt', 'ParamDriver', { target: 'tt', paramPath: 'order' }),
        node('k_roll', 'KeyframeChannelNumber', { target: 'tt', paramPath: 'roll', keyframes: [] }),
        node('k_trk', 'KeyframeChannelNumber', {
          target: 'trk',
          paramPath: 'order',
          keyframes: [],
        }),
      ]),
    ) as RawProject;
    expect(Object.keys(out.state.nodes).sort()).toEqual(['k_roll', 'k_trk', 'trk', 'tt']);
    expect(out.formatVersion).toBe(CONSTRAINT_ORDER_RETIRED_FORMAT);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('2 key/driver node(s)'));
  });

  it('a file with no order comes through unchanged but for its version, and says nothing', () => {
    const before = raw([node('tt', 'TrackTo', { target: 'a' })]);
    const out = migrateRetireConstraintOrder(before) as RawProject;
    expect(out.state.nodes).toEqual(before.state.nodes);
    expect(out.formatVersion).toBe(CONSTRAINT_ORDER_RETIRED_FORMAT);
    expect(console.warn).not.toHaveBeenCalled();
  });
});
