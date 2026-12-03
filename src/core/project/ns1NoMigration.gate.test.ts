// #637 (ns-1) — THE MIGRATION DECISION, recorded as an assertion instead of as a belief.
//
// ── THE DECISION, AND WHY IT IS NOT AN OMISSION ───────────────────────────────────────
//
// This phase ships NO migration, and that is the correct outcome rather than a missing step.
// The reason is measurable: the geometry descriptor is never serialized. It is minted fresh
// from node params on every evaluation and appears in no member of the project schema, so
// there is no old descriptor in any save file to read and convert. What IS persisted is node
// params — and this phase changed none of their shapes. The face-domain material index and
// the corner-domain UV attribute are both DERIVED at read or evaluate time from params that
// did not move.
//
// An issue in this epic opens by asserting the opposite ("the descriptor is serialized into
// the DAG, and the DAG state IS the save format"). That sentence was measured false; the
// issue now carries the correction. This gate is what keeps the corrected version true.
//
// ── WHY THIS IS NOT A VACUOUS ASSERTION ───────────────────────────────────────────────
//
// "Nothing changed" is exactly the kind of claim that passes by reading a constant it also
// defines. Every number here is a comparison between TWO INDEPENDENT SOURCES: bytes frozen
// on disk before the phase began, and live code as it stands now. The fixture cannot be
// regenerated — it is the byte output of the running app, captured before any attribute code
// existed — so the two can only agree by the format genuinely not having moved.
//
// A future phase that DOES need a migration will red this file. That is the intended
// behaviour and the correct response is to write the migration and update these numbers in
// the same commit, with this fixture as its gate — never to relax the comparison.
//
// REF: tools/gates/preNs1Fixture.ts (the frozen bytes);
//      src/core/project/preNs1Fixture.test.ts (the load gate this rides beside);
//      src/core/project/schema.ts + migrations.ts (the two ladders);
//      .anvi/project_management/phases/ns-1-attribute-domains/PLAN.md §5.1, §5.2;
//      issues #637, #636, #395.

import { beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests, getNodeType } from '../dag';
import { registerAllNodes } from '../../nodes/registerAll';
import { MemoryStorage } from '../storage';
import { resolveEvaluatedMesh } from '../../app/resolveEvaluatedMesh';
import { assignedMaterials, primaryMaterial } from '../../app/materialAssignment';
import { boxDescriptor } from '../../app/modifierGeometry';
import { mintMeshAttributes } from '../../nodes/meshAttributes';
import { loadProject, projectPath } from './io';
import { PROJECT_FORMAT_VERSION } from './schema';
import { readPreNs1FixtureBytes } from '../../../tools/gates/preNs1Fixture';
import type { EvalCtx } from '../dag/types';
import { RETIRED_LADDERS } from './retiredLadders';

interface FixtureShape {
  readonly id: string;
  readonly formatVersion: number;
  readonly state: { readonly nodes: Record<string, { readonly type: string; version?: number }> };
}

const fixture = (): FixtureShape =>
  JSON.parse(readPreNs1FixtureBytes().toString('utf8')) as FixtureShape;

const CTX: EvalCtx = { time: { frame: 0, seconds: 0, normalized: 0 } };

/** The two MESH-bearing Objects in the frozen scene (its camera and light pose nothing with
 *  geometry), and the key each must still resolve to. Literals, because the fixture is frozen and the key templates are pinned elsewhere:
 *  a change that re-keys an existing project's geometry reds here with the old and new
 *  strings side by side.
 *
 *  🔴 #638 RE-KEYED THE BOX, DELIBERATELY, AND THE TWO ROWS ARE NOT THE SAME KIND OF PIN.
 *
 *  `n_box` — a box's key is DERIVED from its node params at every `evaluate()` and is
 *  stored nowhere: `GeometryDescriptor` appears in no `ProjectSchema` member and `io.ts`
 *  has zero geometry hits. So folding the attribute component into it re-keys a runtime
 *  cache and nothing else — no persisted byte moves, and no saved project needs a
 *  migration. The row is restated with the component derived from the same mint the
 *  producer uses, rather than as a hash literal no reader could check.
 *
 *  `n_ns1_sphere` — a BAKED key is a different animal and this row is the actual gate.
 *  `bakedGeometryKey(hash, vertexCount)` also indexes the OPFS path the bytes live at, so
 *  moving it orphans every persisted baked mesh in every project, silently: the load finds
 *  nothing at the new address and the mesh simply does not arrive. It stays a frozen
 *  literal. Structurally it is also safe by construction — `faceCountOf` is `null` for
 *  `baked` and `gltf`, so neither can carry an attribute component at all — but "safe by
 *  construction" is a claim, and this literal is what tests it. */
const EXPECTED_GEOMETRY_KEYS: Record<string, string> = {
  n_box: `box|1,1,1|a:${mintMeshAttributes(boxDescriptor([1, 1, 1]), 'evaluate')}`,
  n_ns1_sphere: 'baked|7e1cd74f-425',
};

describe('#637 this phase ships no migration, and the absence is pinned', () => {
  beforeEach(() => {
    __resetRegistryForTests();
    registerAllNodes();
  });

  it('has moved the project format version exactly twenty-two times since the freeze — #915, #920, #930, #389, #1062, #1203, #1224, #1225 twice, #1316, #1227, #1503, #1548, #1668, #1559, #1666, #1762, #1765, #1824, #1812, #1856, then #1811', () => {
    // 🔴 THIS ROW CHANGED SHAPE IN #915, AND THE HEADER ABOVE SAYS WHY IT MAY.
    //
    // It read `toBe(fixture().formatVersion)` — ns-1 shipped no migration, so the frozen
    // bytes and the live constant were equal. #915 ships one (v9 → v10: dropping the
    // channels the retired eager bake wrote and nobody authored), so that equality is now
    // false and SHOULD be: this file's own instruction for a phase that does need a
    // migration is to write it and update the number in the same commit, never to relax
    // the comparison.
    //
    // So the pin is restated, not loosened. The fixture cannot be regenerated — it is
    // frozen app output — so the distance between it and live is the thing to pin, and it
    // is still an exact equality against those frozen bytes. A SECOND unplanned bump reds
    // this row again, which is the whole point of having it.
    // #920 is the SECOND: it drops the dead `TimeSource -> AnimationClip.time` binding
    // that saved projects still carry, now that a clip node no longer samples at an
    // instant. Left in place the evaluator still follows it — it resolves a node's OWN
    // bindings, not its definition's declared inputs — so the clip re-evaluates every
    // frame forever.
    // #930 is the THIRD, planned the same way: the two clip carriers spelled one concept
    // two ways with opposite defaults, so the schema default could not change without a
    // pass that writes every stored clip's value explicitly. Written and numbered in the
    // same commit, as this file instructs.
    // #389 is the FOURTH: the imported glTF child is the last fused kind, and it retires
    // `GltfChild` in the same change rather than leaving it to coexist — so a project
    // saved before this version has no fallback that could render its child, and the
    // pass is the only thing that can split it.
    // #1062 is the FIFTH: a material stops pointing at a numbered UV set and a `vertexColors`
    // boolean, and names the layers it reads instead. Node params are not re-parsed through
    // their schemas on load, so this pass is the only thing that can respell a saved material —
    // without it a replaced map silently samples set 0.
    // #1203 is the SIXTH: the armature band chose a rig's pose by a rule, and the pose now lives
    // on the Object as an `action` edge. Without the pass that writes the rule down as the edge,
    // every saved rig would stop playing on load.
    // #1224 is the SEVENTH: that `action` edge becomes `pose`, the end of the pose wire. Loading
    // checks no socket type, so only a pass that re-points each saved edge to its producer's pose
    // output keeps every saved rig playing, and correctly typed.
    // #1225 is the EIGHTH: the retarget's `sourceClip` (a clip) becomes `source` (the pose wire),
    // re-pointed to each saved producer's pose output for #1224's reason. The NINTH is #1225's second:
    // `LocomotionState.clip` becomes `pose` the same way.
    // #1316 is the TENTH: a stored texture ref's wrap and filters become names. Those fields held
    // glTF's numbers from one import road and three.js's from the other, in one untyped field, and
    // only a pass can respell a saved ref, because params are not re-parsed on load.
    // #1227 is the ELEVENTH: a clip's stored motion becomes timed poses by bone name. A saved key
    // names its bone by an index into one rig's bone order, which only a pass holding the clip's
    // skeleton edge can turn into a name.
    // #1503 is the TWELFTH: `meta.hidden` becomes the `viewport` and `render` params. The schema no
    // longer admits the meta key, so only a pass over the raw file, before the parse strips it, can
    // carry a hidden node across.
    // #1548 is the THIRTEENTH: the Solver's four input leaf types become two leaves that read the
    // input by name. The old types are no longer registered, so only a pass over the raw file can
    // rename a saved leaf before the load looks its type up.
    // #1668 is the FOURTEENTH: a camera switch's `active` and its cut keys held an index into the
    // switch's wires, and become the id of the camera that index picked. Only a pass that sees the
    // saved wires can say which camera an index meant.
    // #1559 is the FIFTEENTH: each Lag node becomes an instance of the built-in Lag template, under
    // its own id (formatMigrations[23]). It was built as a second v23 beside #1668 and renumbered
    // when the two lines merged, since the launch build had already saved projects at #1668's v23.
    // #1666 is the SIXTEENTH: the `Shot` and `Cut` types are gone; each saved Shot becomes cuts on
    // the camera switch (formatMigrations[24]). The types are no longer registered, so only a pass
    // over the raw file can turn one into the keys before the load looks its type up.
    // #1762 is the SEVENTEENTH: a camera's aim moves off its lens onto a Track-To, keys and drivers
    // with it (formatMigrations[25], part of #487). A camera's look-at was a param the render read
    // directly, so only a pass can hand each saved aim to the constraint that now owns it.
    // #1765 is the EIGHTEENTH: a light's aim (a spot's `target`, an area light's `lookAt`, a sun's
    // aim at the origin and its −Y axis) moves onto its rotation or a Track-To, as a camera's did
    // (formatMigrations[26]). The render read those aims directly, so only a pass can hand each
    // saved one to what turns a light now.
    // #1824 is the NINETEENTH: a child in a Group's or an Object's `children` list moves onto its
    // own parent input, reading that holder's world (formatMigrations[27]). Who hangs from whom was
    // held by the parent's list, and only a pass over the saved wires can hand it to the child.
    // #1812 is the TWENTIETH: each object's constraint stack becomes a wired chain
    // (formatMigrations[28]).
    // #1856 is the TWENTY-FIRST: a lens saved past v26 before the v26 step learned to strip its
    // `lookAt`, `roll` and `zoom` loses them (formatMigrations[29]). The v26 step never runs again
    // on such a file, so only a later pass can finish it.
    // #1715 is the TWENTY-SECOND: the ComfyUI preset enum is gone, and a preset node holds the
    // preset's workflow file (formatMigrations[30]).
    // #1879 is the TWENTY-THIRD: a composition's layer list becomes a chain on the Image lane, and a
    // layer's `enabled` becomes `muted` (formatMigrations[31]). The list was a socket the comp held,
    // and only a pass over the saved wires can hand each layer the one behind it.
    // #1811 is the TWENTY-FOURTH: a Track-To or Follow Path loses its `order` (formatMigrations[32]).
    // The wires order the chain since v29, and today's schema refuses the field, so only a pass
    // over the saved file can take it off.
    const MIGRATIONS_SINCE_FREEZE = 24; // #915, #920, #930, #389, #1062, #1203, #1224, #1225 ×2, #1316, #1227, #1503, #1548, #1668, #1559, #1666, #1762, #1765, #1824, #1812, #1856, #1715, #1879, #1811
    expect(PROJECT_FORMAT_VERSION).toBe(fixture().formatVersion + MIGRATIONS_SINCE_FREEZE);
  });

  it('the frozen project still loads through the new ladder: three steps are no-ops, and #389 is the one that acts', () => {
    // The bump is only safe because each migration's precondition is checked against THIS
    // fixture rather than assumed. Three are genuinely no-ops: it carries no bone channel
    // for #915 to examine, and no clip node, so #920 finds no dead `time` binding and #930
    // no `loop` to respell.
    //
    // 🔴 #389 IS NOT A NO-OP HERE, and saying so is the point of this row. The fixture holds
    // a fused `GltfChild`, so the split pass DOES rewrite it — which is exactly why the
    // geometry row below matters: the frozen project must resolve to the same two meshes
    // THROUGH that rewrite, not because nothing touched it. An earlier wording of this row
    // claimed every step found nothing to do; it was measured false the moment it was
    // asserted rather than described.
    const before = Object.values(fixture().state.nodes);
    expect(before.length).toBeGreaterThan(0); // a filter over an empty table reports clean
    expect(before.filter((n) => n.type === 'KeyframeChannelVec3').length).toBe(0);
    expect(before.filter((n) => n.type === 'AnimationClip').length).toBe(0);
    expect(before.filter((n) => n.type === 'TransformClip').length).toBe(0);
    // The one the split will act on. Pinned so that a fixture losing it would red here
    // rather than quietly making the geometry row below prove less than it claims.
    expect(before.filter((n) => n.type === 'GltfChild').length).toBe(1);
  });

  it('did not move any node’s version', () => {
    const recorded = new Map<string, number | undefined>();
    for (const node of Object.values(fixture().state.nodes)) {
      recorded.set(node.type, node.version);
    }
    expect(recorded.size).toBeGreaterThan(0); // a loop that never ran reports clean

    // 🔴 #389 — RETIRED types are skipped, and the exclusion is derived rather than listed.
    // A type the split retired has NO live registry entry, so `getNodeType` answers
    // `undefined` and the comparison below would report it as a version move — which is a
    // different fact with a different fix. Its params are not stranded: `RETIRED_LADDERS`
    // is exactly the record that says how they normalise, and the format migration is what
    // reads it. Deriving the skip from that map rather than naming `GltfChild` here means
    // the next retirement enrols itself, and a type that is neither live NOR retired still
    // reds — which is the case this row actually protects against.
    const moved: string[] = [];
    const retired: string[] = [];
    for (const [type, version] of recorded) {
      if (RETIRED_LADDERS[type]) {
        retired.push(type);
        continue;
      }
      const live = getNodeType(type)?.version;
      if (live !== version) moved.push(`${type}: fixture ${version} → registry ${live}`);
    }
    expect(moved).toEqual([]);
    // ANTI-VACUITY for the skip: the fixture really does carry a retired kind, so the
    // branch above is exercised rather than merely present. Without this the exclusion
    // could go stale into a no-op and nothing would say so.
    expect(retired).toContain('GltfChild');
  });

  it('loads and resolves to the SAME geometry as before the phase', async () => {
    const storage = new MemoryStorage();
    const bytes = readPreNs1FixtureBytes();
    await storage.write(projectPath(fixture().id), new Uint8Array(bytes));
    const project = await loadProject(storage, fixture().id);

    for (const [nodeId, key] of Object.entries(EXPECTED_GEOMETRY_KEYS)) {
      const mesh = resolveEvaluatedMesh(project.state, nodeId, CTX);
      expect(mesh, `${nodeId} no longer resolves to a mesh`).not.toBeNull();
      expect(mesh!.geometry.key, `${nodeId} re-keyed`).toBe(key);
    }
  });

  it('reads the old project’s materials through the attribute system, unchanged', async () => {
    const storage = new MemoryStorage();
    const bytes = readPreNs1FixtureBytes();
    await storage.write(projectPath(fixture().id), new Uint8Array(bytes));
    const project = await loadProject(storage, fixture().id);

    // The point of the whole phase, checked against a project saved before any of it
    // existed: every mesh in it still reports exactly one material, and reports it.
    for (const nodeId of Object.keys(EXPECTED_GEOMETRY_KEYS)) {
      const mesh = resolveEvaluatedMesh(project.state, nodeId, CTX)!;
      expect(assignedMaterials(mesh.materials), `${nodeId} material count`).toHaveLength(1);
      expect(primaryMaterial(mesh.materials), `${nodeId} material`).not.toBeNull();
    }
  });
});
