// Migration runner. v0.5 ships with no migrations registered — the runner
// itself is mandatory before the first schema bump (THESIS.md §52, V4).
//
// Two ladders run on load:
//   1. Project-format migrations: formatVersion N → N+1 over the whole file.
//   2. Per-node migrations: each node's recorded version → its registered
//      definition version, using `def.migrations[v]`.
//
// A loaded project that's already current passes through unchanged.
//
// REF: THESIS.md §52, krama K5 step 7.

import { TEMPLATE_DEFINITION_TYPE } from '../dag/templates';
import { builtinDefinition } from '../../app/builtinTemplates';
import { planTemplateInstance } from '../../app/templates';
import { getNodeType } from '../dag/registry';
import { normalizeRetiredParams } from './retiredLadders';
import { RETIRED_NODE_TYPES } from './oldImports';
// The ONE edge walk from clip to rig, and the ONE radians→degrees helper the
// mint uses. Imported rather than re-implemented: a second copy of either would
// compare unequal for reasons that have nothing to do with authoring, and the
// walk's own header forbids a second answer to "which clip drives this bone".
// `core/project` → `app` is the direction `retiredLadders` already takes.
import { boundClipsForAsset, boneIndexOf } from '../../app/animate/boundClipsForAsset';
import type { GraphNodeLike } from '../../app/animate/boundClipsForAsset';
import { gltfChannelDagId, gltfChildDagId } from '../import/gltfImportChain';
import { radVec3ToDeg } from '../../viewport/rotation';
import { edgeTarget } from '../../app/animate/graphNodes';
import { buildShotOps } from '../../app/shotOps';
import { applyOp, type DagState } from '../dag';
import { posesFromKeyframes } from '../import/keyframePoses';
import type { AnimationKeyframe } from '../../nodes/types';
import type { Node } from '../dag/types';
import { PROJECT_FORMAT_VERSION, type Project } from './schema';
import { STYLIZED_REALISM_META, STYLIZED_REALISM_WORKFLOW } from '../comfy/builtinWorkflows';
import { writeBasherControllerValues } from '../comfy/basherControllers';
import type { ComfyApiJson } from '../comfy/comfyGraph';
import { socketsOfWorkflow } from '../comfy/workflowSockets';
import { COLOR_LAYER, uvLayerName } from '../../nodes/attributes';
import {
  FILTER_NAME_OF_GLTF,
  FILTER_NAME_OF_THREE,
  WRAP_NAME_OF_GLTF,
  WRAP_NAME_OF_THREE,
} from '../../nodes/materialSchema';
import * as THREE from 'three';
import {
  quaternionFromEulerDeg,
  resolvedQuaternionOf,
  rotationWriteOf,
  withResolvedRotation,
} from '../../app/resolvedRotation';
import { trackToQuaternion } from '../../app/resolveTrackTo';
import { useNotificationStore } from '../../app/stores/notificationStore';
import type { Quat, RotationModeFields } from '../../nodes/types';

type FormatMigration = (raw: unknown) => unknown;

/** #1824 — the format version the children-to-parent-input conversion produces. One constant, as
 *  open PRs number their own conversions from the same base and one of them may land first. */
export const PARENT_INPUTS_FORMAT = 28;

/** #1812 — the format version the constraint-stacks-to-chains conversion produces. */
export const CONSTRAINT_CHAINS_FORMAT = PARENT_INPUTS_FORMAT + 1;

/** #1856 — the format version that finishes the v26 lens strip on files saved past v26 without it. */
export const CAMERA_LENS_STRIP_FORMAT = CONSTRAINT_CHAINS_FORMAT + 1;

/** #1715 — the format version where a ComfyUI workflow node holds its workflow file and the
 *  preset enum is gone. */
export const WORKFLOW_FILES_FORMAT = CAMERA_LENS_STRIP_FORMAT + 1;

/** #1879 — the format version the layer-list-to-chain conversion produces. It landed after
 *  #1715's workflow files, so it numbers from there. */
export const LAYER_CHAINS_FORMAT = WORKFLOW_FILES_FORMAT + 1;

/** #1811 — the format version whose constraint steps carry no `order`: the wires are the order.
 *  It landed after #1879's layer chains, so it numbers from there. */
export const CONSTRAINT_ORDER_RETIRED_FORMAT = LAYER_CHAINS_FORMAT + 1;

/** Ladder of project-format migrations keyed by source version. */
const formatMigrations: Record<number, FormatMigration> = {
  // v1 → v2 (#199): retire the AnimationLayer wrapper graph-wide.
  1: migrateAnimationLayers,
  // v2 → v3 (#365 Phase 5a): split each fused BoxMesh into Object + BoxData.
  2: migrateFusedBoxToSplit,
  // v3 → v4 (#384 Stage C · C1): split each fused SphereMesh into Object + SphereData.
  // A DISTINCT format version, NOT folded into the box's 2→3: a project already saved
  // at v3 (post-box-split) with a fused sphere would never re-run a 2→3 pass, so its
  // sphere would never split — a silent, permanent data loss for exactly the projects
  // most likely to exist.
  3: migrateFusedSphereToSplit,
  // v4 → v5 (#385 Stage C · C2): split each fused Curve into Object + CurveData.
  // Its OWN format version for the same reason as the sphere's: a project saved at
  // v4 (post-sphere-split) carrying a fused curve would never re-run an earlier pass.
  4: migrateFusedCurveToSplit,
  // v5 → v6 (#386 Stage C · C3): split the four posable lights into Object + LightData
  // (AmbientLight stays fused). Its OWN format version for the same reason: a project
  // saved at v5 (post-curve-split) carrying a fused light would never re-run an earlier
  // pass, so its light would never split — a silent, permanent data loss.
  5: migrateFusedLightToSplit,
  // v6 → v7 (#387 Stage C · C4): split the two fused cameras into Object + CameraData.
  // Its OWN format version for the same reason as every kind before it: a project saved
  // at v6 (post-light-split) carrying a fused camera would never re-run an earlier pass,
  // so its camera would never split — a silent, permanent data loss.
  6: migrateFusedCameraToSplit,
  // v7 → v8 (#388 Stage C · C5): split each fused BakedMesh into Object + BakedData.
  // Its OWN format version for the same reason as every kind before it: a project saved
  // at v7 (post-camera-split) carrying a fused baked mesh would never re-run an earlier
  // pass, so its baked mesh would never split — a silent, permanent data loss.
  7: migrateFusedBakedMeshToSplit,
  // v8 → v9 (#609): fold each ParamDriver's `inVec` binding onto its `in` socket.
  // Its OWN format version rather than a fold into an earlier step, for the same reason
  // every split above owns one: a project saved at v8 would never re-run an earlier
  // pass, so its driver would keep a binding on a socket that no longer exists — the
  // edge would simply vanish on load and the param would silently stop being driven.
  8: migrateDriverInVecToIn,
  // v9 → v10 (#915): drop the eager bake's unauthored per-bone channels. Its OWN
  // format version for the same reason as every step above: a project saved at v9
  // would never re-run an earlier pass, so its rig would stay frozen at the end of
  // its first cycle forever.
  9: migrateDropUnauthoredEagerChannels,
  // v10 → v11 (#920): drop the dead `time` binding on every saved `AnimationClip`.
  // Its OWN format version for the same reason as every step above: a project saved
  // at v10 would never re-run an earlier pass, so its clip would keep a binding on a
  // socket that no longer exists — and unlike a vanished edge, this one is still
  // FOLLOWED, re-evaluating the clip on every frame forever.
  10: migrateDropAnimationClipTimeEdge,
  // v11 → v12 (#930): one vocabulary for what a clip does past its last key.
  // The two carriers spelled it two ways with OPPOSITE defaults, so this pass
  // writes every stored clip's value EXPLICITLY — which is what makes changing
  // the schema default safe. Without it, every project omitting the key would
  // silently change behaviour on load.
  11: migrateClipLoopToTriState,
  // v12 → v13 (#389 Stage C · C6): split each fused GltfChild into Object + GltfData.
  // Its OWN format version for the same reason as every split above: a project saved at
  // an earlier version carrying a fused imported child would never re-run an earlier pass,
  // so its child would never split — and unlike the earlier kinds there is no fused
  // fallback left to render it, because `GltfChild` retires in the same change.
  12: migrateFusedGltfChildToSplit,
  // v13 → v14 (#1062): a material NAMES the UV layer it samples and the colour layer it reads,
  // instead of pointing at a numbered UV set and carrying a `vertexColors` boolean. Its OWN format
  // version for the reason every step above owns one, and with a sharper edge here: node params
  // are NOT re-parsed through their schemas on load, so this pass is the only thing that can
  // rewrite them. Without it a saved material keeps a number that nothing reads any more, and its
  // replaced map silently samples UV set 0 — a picture that is wrong with nothing said.
  13: migrateMaterialLayerNames,
  // v14 → v15 (#1203): an armature Object carries its pose as an `action` edge. The band used to
  // pick a rig's pose by a rule (the one clip wired to its skeleton); this pass writes that rule
  // down as the edge, so every saved rig poses exactly as it did.
  14: migrateSkeletonObjectAction,
  // v15 → v16 (#1224): the armature Object takes the pose wire. Its `action` input (a clip)
  // becomes `pose` (a PosedSkeleton); each saved edge is re-pointed to its producer's pose
  // OUTPUT, not just renamed, because loading checks no socket type.
  15: migrateObjectActionToPose,
  // v16 → v17 (#1225): the retarget reads the pose wire. `RetargetClip.sourceClip` (a clip)
  // becomes `source` (a PosedSkeleton), re-pointed to the source's pose output for the same
  // reason as v16: loading checks no socket type.
  16: migrateRetargetSourceToPose,
  // v17 → v18 (#1225): locomotion reads the pose wire. `LocomotionState.clip` becomes `pose`,
  // re-pointed to the producer's pose output for v16's reason.
  17: migrateLocomotionClipToPose,
  // v18 → v19 (#1316): a stored texture ref's sampler (wrap, filters) by NAME. The numbers were two
  // vocabularies in one field — glTF's (10497) from the clone road, three's (1000) from the native
  // road and director uploads — and both become the same name.
  18: migrateSamplerNames,
  // v19 → v20 (#1227): an `AnimationClip`'s stored motion becomes timed poses, bones by NAME with
  // quaternions — the shape the clip value already carried — instead of a key per bone INDEX with
  // XYZ euler angles. The index is resolved through the clip's own skeleton edge, here, because
  // nothing downstream holds the bone order a saved index was counted against.
  19: migrateClipKeysToPoses,
  // v20 → v21 (#1503): `meta.hidden` becomes the `viewport` and `render` params, both off — the eye
  // hid a node from the viewport AND the render, and those are the two flags that say so now.
  20: migrateHiddenToVisibilityParams,
  // v21 → v22 (#1548): the Solver's four input leaves become the two named body-input leaves —
  // each reads the input it stood for by name, so no leaf type is tied to the Solver.
  21: migrateSolverLeavesToBodyInputs,
  // v22 → v23 (#1668): a camera switch names its camera. `CameraSelect.active` and every cut key on
  // it held an index into the switch's wires, so deleting a camera re-pointed every later cut; each
  // becomes the id of the camera it picked, read through the wires as saved.
  22: migrateCameraCutsToIds,
  // v23 → v24 (#1559): each Lag node becomes an instance of the built-in Lag template, holding the
  // Lag's factor, start frame and controller, reading its `in`, under the Lag's own id. First it
  // finishes #1668 for a v23 file the graph build saved, which never ran it (#1679).
  23: (raw) => migrateLagNodesToTemplate(finishCameraCutsForGraphV23(raw)),
  // v24 → v25 (#1666): the `Shot` and `Cut` node types are gone — nothing read them. Each saved Shot
  // becomes the cuts the Shots panel writes (a cut to its camera at its start, and back at its
  // end), and each Cut is dropped.
  24: migrateShotsToCuts,
  // v25 → v26 (#1762, part of #487): each camera's aim (its lens `lookAt` and `roll`) becomes a
  // Track-To at the bottom of its stack, aim point in parent space, keys and drivers moved over.
  25: migrateCameraAimToTrackTo,
  // v26 → v27 (#1765): a light is turned by its own rotation or a Track-To, shining down its
  // local −Z. A spot's `target` and an area light's `lookAt` become a Track-To; a sun's old
  // aims (at the origin at rotation 0, down its −Y otherwise) are written into its rotation, or
  // into a Track-To when its position moves.
  26: migrateLightAimToTurn,
  // v27 → v28 (#1824): a child names its parent. Each Object, Group or Null in a Group's or an
  // Object's `children` list moves onto its own parent input, reading that holder's world; the
  // holder draws it from there. Keyed off one constant so a renumber is one line.
  [PARENT_INPUTS_FORMAT - 1]: migrateChildrenToParentInputs,
  // v28 → v29 (#1812): each object's constraint stack becomes a wired chain, and a followed object's
  // own position becomes zero, as a Follow Path now adds it to the path.
  [CONSTRAINT_CHAINS_FORMAT - 1]: migrateConstraintsToChains,
  // v29 → v30 (#1856): a lens saved past v26 still holding `lookAt`, `roll` or `zoom` loses them, as
  // the v26 step does now; a file saved before the step learned to strip them never ran it again.
  [CAMERA_LENS_STRIP_FORMAT - 1]: migrateStaleLensFields,
  // v30 → v31 (#1715): the ComfyUI preset enum is gone. A preset node becomes the generic workflow
  // node holding the preset's workflow file, its pass wires on the sockets of the same names and
  // its output wires on the file's output.
  [WORKFLOW_FILES_FORMAT - 1]: migratePresetsToWorkflowFiles,
  // v31 → v32 (#1879): a composition's layer list becomes a chain on the Image lane. Each layer
  // reads the one behind it on `below`, the comp reads the front layer on `in`, and a layer's
  // `enabled` becomes `muted` (inverted), the stack mute that bypasses it.
  [LAYER_CHAINS_FORMAT - 1]: migrateLayerListsToChains,
  // v32 → v33 (#1811): a Track-To or Follow Path loses its `order`. Since v29 the wires order the
  // chain, and the field only said where a new step joined, which is now always the top.
  [CONSTRAINT_ORDER_RETIRED_FORMAT - 1]: migrateRetireConstraintOrder,
};

// ── v1 → v2: AnimationLayer retirement (#199) ──────────────────────────────
// Reverses what `addLayer` wired (addLayer.ts:88-123). For each AnimationLayer
// L wrapping target T with channels C wired into L.animation:
//   1. re-target each channel C to T (params.target = T) and FOLD L's gate/blend
//      onto it (mute/weight — the only behaviour the wrapper carried, V57 §11),
//   2. re-point every consumer edge L.out → T.out (the splice, reversed),
//   3. delete L. Its channels are now FREE-FLOATING direct channels.
// Runs on RAW JSON BEFORE ProjectSchema.parse, so the now-removed AnimationLayer
// node type is never looked up by the registry. solo / boneMask were inert
// (never filtered channels — AnimationLayer.ts:88-92) → dropped, but LOGGED when
// non-default so the loss is never silent (V38). REF: docs/UNIFICATION-DESIGN.md §4.

interface RawRef {
  node?: string;
  socket?: string;
}
interface RawNode {
  id?: string;
  type?: string;
  version?: number;
  params?: Record<string, unknown>;
  inputs?: Record<string, RawRef | RawRef[]>;
}

function asRefs(binding: RawRef | RawRef[] | undefined): RawRef[] {
  if (Array.isArray(binding)) return binding;
  return binding ? [binding] : [];
}

/** Replace any ref to `fromNode` with `toNode` (preserving the socket) in a
 *  binding, keeping the binding's single-vs-list shape. */
function remapBinding(
  binding: RawRef | RawRef[] | undefined,
  fromNode: string,
  toNode: string,
): RawRef | RawRef[] | undefined {
  if (Array.isArray(binding)) {
    return binding.map((r) => (r.node === fromNode ? { ...r, node: toNode } : r));
  }
  if (binding && binding.node === fromNode) return { ...binding, node: toNode };
  return binding;
}

export function migrateAnimationLayers(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode>; outputs?: Record<string, RawRef> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 2 };

  const layers = Object.values(nodes).filter((n) => n?.type === 'AnimationLayer');
  for (const layer of layers) {
    const layerId = layer.id;
    if (!layerId) continue;
    const targetId = asRefs(layer.inputs?.target)[0]?.node;
    const channelRefs = asRefs(layer.inputs?.animation);
    const lw = typeof layer.params?.weight === 'number' ? (layer.params.weight as number) : 1;
    const muted = layer.params?.mute === true;

    // Surface the dropped inert semantics (no silent loss, V38).
    const boneMask = layer.params?.boneMask;
    if (layer.params?.solo === true || (Array.isArray(boneMask) && boneMask.length > 0)) {
      console.warn(
        `[migrateAnimationLayers] layer "${layerId}" had solo/boneMask set; these were ` +
          `never wired (inert) and are dropped (#199). Reintroduce as per-channel solo / a ` +
          `ChannelGroup if a real need appears.`,
      );
    }

    // 1 — re-target each channel to the wrapped node + fold gate/blend on.
    for (const cref of channelRefs) {
      const ch = cref.node ? nodes[cref.node] : undefined;
      if (!ch) continue;
      ch.params = ch.params ?? {};
      if (targetId) ch.params.target = targetId;
      if (lw !== 1) ch.params.weight = lw;
      if (muted) ch.params.mute = true;
    }

    // 2 — re-point every consumer edge L.out → T.out (reverse the splice).
    if (targetId) {
      for (const n of Object.values(nodes)) {
        if (!n.inputs) continue;
        for (const socket of Object.keys(n.inputs)) {
          n.inputs[socket] = remapBinding(n.inputs[socket], layerId, targetId)!;
        }
      }
      const outputs = proj.state?.outputs;
      if (outputs) {
        for (const k of Object.keys(outputs)) {
          if (outputs[k]?.node === layerId) outputs[k] = { ...outputs[k], node: targetId };
        }
      }
    }

    // 3 — delete the layer node; its channels are now free-floating.
    delete nodes[layerId];
  }

  return { ...proj, formatVersion: 2 };
}

// ── v2 → v3: fused BoxMesh → Object + BoxData (object↔data split, #365 Ph5a) ──
// Splits each fused `BoxMesh` B into an `Object` O (owns the transform) + a fresh
// `BoxData` D (owns geometry `size` + material). O INHERITS B's id, so every
// consumer edge, channel `target`, constraint `target` and saved selection that
// named B still resolves — only `size`/`material.*` channels re-target to D (the
// §5 id-stability crux; getting it backwards silently orphans every channel).
// Each box is first normalized through BoxMesh's OWN version ladder, so an old
// node-version box (v1 no-scale, v2 {name,color} material) reaches the current v4
// shape BEFORE the split — its inline material keeps its byte-identical migrated
// look (roughness 0.5, not the new-box 0.3). Runs on RAW JSON before the schema
// parses. REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5.

/** A channel `paramPath` that addresses the DATA half (geometry/material), so its
 *  channel must follow the data node. Everything else (position/rotation/scale)
 *  stays on the inherited-id Object and needs no re-target. */
function isDataParamPath(paramPath: unknown): boolean {
  if (typeof paramPath !== 'string') return false;
  return (
    // Box geometry (the v2→v3 pass — coexisting saves still migrate through it).
    paramPath === 'size' ||
    paramPath.startsWith('size.') ||
    paramPath.startsWith('size[') ||
    // Sphere geometry (the v3→v4 pass, #384) — scalar params, no sub-paths.
    paramPath === 'radius' ||
    paramPath === 'widthSegments' ||
    paramPath === 'heightSegments' ||
    // Curve geometry (the v4→v5 pass, #385) — the control points, closure, and
    // sampling resolution all live on the CurveData half now.
    paramPath === 'points' ||
    paramPath.startsWith('points.') ||
    paramPath.startsWith('points[') ||
    paramPath === 'closed' ||
    paramPath === 'resolution' ||
    // Light shading (the v5→v6 pass, #386) — a posable light's kind + intensity/
    // colour/falloff/aim all live on the LightData half now. Bare `color`/`intensity`
    // are LIGHT-only here (a mesh material's colour is `material.base.color`, covered
    // by the `startsWith('material')` arm below); and this arm only ever fires for a
    // channel whose `target` is a FORMER LIGHT id (the caller gates on the light map),
    // so a MaterialOverride's own bare `color` channel is never mis-retargeted.
    //
    // ⚠️ THIS PREDICATE IS SHARED BY ALL FIVE SPLIT PASSES (box v2→v3, sphere v3→v4,
    // curve v4→v5, light v5→v6, camera v6→v7). Each pass gates on its OWN id map, so a
    // name added for one kind can still fire for an EARLIER kind's node if that kind
    // happens to own a param of the same name — and it would move a channel that should
    // have stayed on the Object, silently. Checked for this pass: none of BoxMesh (size),
    // SphereMesh (radius/widthSegments/heightSegments) or Curve (points/closed/
    // resolution) owns any name above (`widthSegments` ≠ `width` — these are exact
    // matches, not prefixes). The combined box+sphere+curve+light migration fixture
    // runs the earlier kinds' channels THROUGH this pass as live controls. When a SIXTH
    // kind adds its names here, re-run that check — a collision has no compiler and no
    // runtime error, only a channel that quietly stops rendering.
    paramPath === 'lightKind' ||
    paramPath === 'intensity' ||
    paramPath === 'color' ||
    paramPath === 'distance' ||
    paramPath === 'decay' ||
    paramPath === 'angle' ||
    paramPath === 'penumbra' ||
    paramPath === 'width' ||
    paramPath === 'height' ||
    paramPath === 'target' ||
    paramPath === 'lookAt' ||
    paramPath === 'tex' ||
    // Camera lens (the v6→v7 pass, #387) — the whole lens moves to the CameraData:
    // how it projects, its focal length / ortho scale, clip planes, the DoF bag, and
    // (parity-first, #387 D1) the aim params `lookAt`/`roll`. `lookAt` is already
    // listed above for the area light and wants moving for both kinds, so it needs no
    // second arm.
    //
    // COLLISION CHECK, re-run for this pass as the block above instructs. None of the
    // eleven names below is owned by ANY earlier split kind: box (`size`), sphere
    // (`radius`/`widthSegments`/`heightSegments`), curve (`points`/`closed`/
    // `resolution`), light (`lightKind`/`intensity`/`color`/`distance`/`decay`/`angle`/
    // `penumbra`/`width`/`height`/`target`/`lookAt`/`tex`), nor by the `Object` half
    // every kind produces (`position`/`rotation`/`scale`).
    //
    // ⚠️ AND THE PRECISE STATEMENT OF WHY THAT IS ENOUGH, because the obvious one is
    // wrong: a camera name CAN fire during an earlier pass. `paramPath` is free text,
    // so nothing stops a channel carrying `paramPath: 'fov'` while targeting a box —
    // and the box pass, gating only on its own id map plus this predicate, WILL move it
    // to the BoxData. That is not new with the camera: `intensity` (a light name) has
    // behaved this way for a box since #386. It is harmless for exactly one reason —
    // no earlier kind OWNS any of these names, so such a channel was already driving
    // nothing, and the re-target moves an inert channel between two halves of the same
    // subject without changing a single rendered value. The check that actually matters
    // is therefore the ownership one above; a name that an earlier kind DID own would
    // be a real, silent mis-move. Both properties are pinned in migrations.test.ts.
    paramPath === 'projection' ||
    paramPath === 'fov' ||
    paramPath === 'zoom' ||
    paramPath === 'near' ||
    paramPath === 'far' ||
    paramPath === 'sensorSize' ||
    paramPath === 'dofEnabled' ||
    paramPath === 'focusDistance' ||
    paramPath === 'fStop' ||
    paramPath === 'focusOnTarget' ||
    paramPath === 'roll' ||
    // Baked geometry (the v7→v8 pass, #388) — the OPFS handle moves to the BakedData.
    // ONE name, not two: a baked mesh's other data param is `material`, already covered
    // by the shared arm below since the box pass. (Whether a `geometry` channel is
    // MEANINGFUL is a separate question — a content-hashed buffer handle is not
    // interpolatable — but a channel naming it must still follow the param, or it
    // silently orphans instead of visibly doing nothing.)
    //
    // COLLISION CHECK, re-run for this pass as the block above instructs. `geometry` is
    // owned by exactly two node types in all of `src/nodes/` — `BakedMesh` (this pass's
    // source) and `BakedData` (its target). No earlier split kind owns it: box (`size`),
    // sphere (`radius`/`widthSegments`/`heightSegments`), curve (`points`/`closed`/
    // `resolution`), light (the shading set), camera (the lens set), nor the `Object`
    // half (`position`/`rotation`/`scale`). So the camera's argument carries unchanged:
    // an earlier pass CAN move a stray `geometry` channel off a box, and it is inert
    // because no earlier kind owns the name. ⚠️ #389 splits `GltfAsset`, which DOES own
    // a geometry-ish handle — re-run this check there rather than assuming it holds.
    paramPath === 'geometry' ||
    // Material — shared by both mesh primitives and the baked mesh (the data half owns
    // the look). A curve has no material, so a curve target never reaches this arm.
    paramPath.startsWith('material')
  );
}

/** A collision-free id for the split-off data node, derived from the box id. */
function freshDataId(nodes: Record<string, RawNode>, boxId: string): string {
  let id = `${boxId}__data`;
  let n = 1;
  while (nodes[id]) id = `${boxId}__data${n++}`;
  return id;
}

export function migrateFusedBoxToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 3 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const boxDataVersion = getNodeType('BoxData')?.version ?? 1;

  // boxId → its split-off data node id (used to re-target data-half channels).
  const dataIdByBox = new Map<string, string>();

  for (const box of Object.values(nodes)) {
    if (box?.type !== 'BoxMesh' || !box.id) continue;

    // Normalize the box through BoxMesh's OWN migration ladder first (reuse, not a
    // parallel copy), so an old-node-version box reaches the v4 shape — keeping its
    // material's byte-identical migrated look — BEFORE it is split.
    const params = normalizeRetiredParams('BoxMesh', box.version, {
      ...(box.params ?? {}),
    });

    const dataId = freshDataId(nodes, box.id);
    dataIdByBox.set(box.id, dataId);

    // The DATA half — geometry + material, no transform, no inputs.
    nodes[dataId] = {
      id: dataId,
      type: 'BoxData',
      version: boxDataVersion,
      params: { size: params.size, material: params.material },
      inputs: {},
    };

    // The OBJECT half — B converted IN PLACE (inherits the id). Owns the transform,
    // points at the data node through `data`; any pre-existing inputs are kept.
    box.type = 'Object';
    box.version = objectVersion;
    box.params = {
      position: params.position,
      rotation: params.rotation,
      scale: params.scale,
    };
    box.inputs = { ...(box.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject
  // by `params.target` (node id) + `params.paramPath`; position/rotation/scale
  // channels keep target = the box id (now the Object) and need no change.
  if (dataIdByBox.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdByBox.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 3 };
}

// ── v3 → v4: fused SphereMesh → Object + SphereData (object↔data split, #384) ──
// The exact mirror of the box split above, per-kind. Splits each fused `SphereMesh`
// S into an `Object` O (owns the transform) + a fresh `SphereData` D (owns geometry
// radius/widthSegments/heightSegments + material). O INHERITS S's id, so every
// consumer edge, channel `target`, constraint `target` and saved selection that named
// S still resolves — only radius/ws/hs/material channels re-target to D (the §5
// id-stability crux; getting it backwards silently orphans every geometry channel).
// Each sphere is first normalized through SphereMesh's OWN version ladder, so an old
// node-version sphere reaches the current v4 shape BEFORE the split — its inline
// material keeps its byte-identical migrated look. Runs on RAW JSON before the schema
// parses. REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5.
export function migrateFusedSphereToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 4 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const sphereDataVersion = getNodeType('SphereData')?.version ?? 1;

  // sphereId → its split-off data node id (used to re-target data-half channels).
  const dataIdBySphere = new Map<string, string>();

  for (const sphere of Object.values(nodes)) {
    if (sphere?.type !== 'SphereMesh' || !sphere.id) continue;

    // Normalize the sphere through SphereMesh's OWN migration ladder first (reuse, not
    // a parallel copy), so an old-node-version sphere reaches the v4 shape — keeping
    // its material's byte-identical migrated look — BEFORE it is split.
    const params = normalizeRetiredParams('SphereMesh', sphere.version, {
      ...(sphere.params ?? {}),
    });

    const dataId = freshDataId(nodes, sphere.id);
    dataIdBySphere.set(sphere.id, dataId);

    // The DATA half — geometry (radius/ws/hs) + material, no transform, no inputs.
    nodes[dataId] = {
      id: dataId,
      type: 'SphereData',
      version: sphereDataVersion,
      params: {
        radius: params.radius,
        widthSegments: params.widthSegments,
        heightSegments: params.heightSegments,
        material: params.material,
      },
      inputs: {},
    };

    // The OBJECT half — S converted IN PLACE (inherits the id). Owns the transform,
    // points at the data node through `data`; any pre-existing inputs are kept.
    sphere.type = 'Object';
    sphere.version = objectVersion;
    sphere.params = {
      position: params.position,
      rotation: params.rotation,
      scale: params.scale,
    };
    sphere.inputs = { ...(sphere.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject by
  // `params.target` (node id) + `params.paramPath`; position/rotation/scale channels
  // keep target = the sphere id (now the Object) and need no change.
  if (dataIdBySphere.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdBySphere.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 4 };
}

// ── v4 → v5: fused Curve → Object + CurveData (object↔data split, #385) ──
// The per-kind mirror of the box/sphere splits, for the FIRST non-mesh data. Splits
// each fused `Curve` C into an `Object` O (owns the transform) + a fresh `CurveData`
// D (owns the control points + closed + resolution). O INHERITS C's id, so every
// consumer edge, channel `target`, constraint `target`, FollowPath `curve` ref and
// saved curve-point selection (nodeId,pointId) that named C still resolves — only
// points/closed/resolution channels re-target to D. Each curve is first normalized
// through Curve's OWN version ladder (v1 bare-Vec3 points → v2 {id,co}), so an old
// node-version curve reaches the id'd-points shape BEFORE the split — keeping the
// stable point ids (epic #453) that the selection and #326 undo fix depend on.
// #349 (which world the points live in) is unchanged: samples stay LOCAL, the world
// seam is untouched. Runs on RAW JSON before the schema parses.
// REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5; K23; issue #385.
export function migrateFusedCurveToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 5 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const curveDataVersion = getNodeType('CurveData')?.version ?? 1;

  // curveId → its split-off data node id (used to re-target data-half channels).
  const dataIdByCurve = new Map<string, string>();

  for (const curve of Object.values(nodes)) {
    if (curve?.type !== 'Curve' || !curve.id) continue;

    // Normalize the curve through Curve's OWN migration ladder first (reuse, not a
    // parallel copy), so a v1 bare-Vec3 curve reaches the v2 {id,co} shape — minting
    // the stable point ids — BEFORE it is split.
    const params = normalizeRetiredParams('Curve', curve.version, {
      ...(curve.params ?? {}),
    });

    const dataId = freshDataId(nodes, curve.id);
    dataIdByCurve.set(curve.id, dataId);

    // The DATA half — points + closed + resolution, no transform, no inputs. A curve
    // has no material (it is not render geometry).
    nodes[dataId] = {
      id: dataId,
      type: 'CurveData',
      version: curveDataVersion,
      params: {
        points: params.points,
        closed: params.closed,
        resolution: params.resolution,
      },
      inputs: {},
    };

    // The OBJECT half — C converted IN PLACE (inherits the id). Owns the transform,
    // points at the data node through `data`; any pre-existing inputs are kept.
    curve.type = 'Object';
    curve.version = objectVersion;
    curve.params = {
      position: params.position,
      rotation: params.rotation,
      scale: params.scale,
    };
    curve.inputs = { ...(curve.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject by
  // `params.target` (node id) + `params.paramPath`; position/rotation/scale channels
  // keep target = the curve id (now the Object) and need no change.
  if (dataIdByCurve.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdByCurve.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 5 };
}

// ── v5 → v6: fused posable lights → Object + LightData (object↔data split, #386) ──
// The per-kind mirror of the box/sphere/curve splits, for the SECOND non-mesh data and
// the FIRST PARTIAL retirement: only the FOUR posable kinds split (Directional / Point /
// Spot / Area) → an `Object` O (owns the transform) + a fresh `LightData` D (owns the
// shading — kind + intensity/colour/falloff/aim). AmbientLight is SKIPPED (ambient = a
// World datablock, only four light OBJECT types exist). O INHERITS the light's id, so
// every consumer edge, channel `target`, Track-To target, rig index-correspondence and
// saved selection still resolves — only shading channels re-target to D.
//
// One collapsed LightData schema cannot carry four different per-kind defaults, so each
// shading field is hydrated from the SOURCE KIND'S OWN zod default (Area intensity 5,
// Spot penumbra 0.1, …), NOT LightData's collapsed default — otherwise a migrated area
// light saved without an intensity would silently drop from 5 to 1 (a 5× lighting shift
// that still "looks like a light"). Ranges on LightData are the SUPERSET across kinds
// (intensity max(100)), so an existing `intensity:50` area light re-parses on load.
//
// Runs on RAW JSON before the schema parses. REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5;
// issue #386.

/** Fused light node TYPE → the LightData `lightKind` discriminator. AmbientLight is
 *  intentionally absent — it does not split. */
const LIGHT_KIND_OF: Record<string, 'Directional' | 'Point' | 'Spot' | 'Area'> = {
  DirectionalLight: 'Directional',
  PointLight: 'Point',
  SpotLight: 'Spot',
  AreaLight: 'Area',
};

/** Build a posable light's LightData param bag from its fused params, hydrating each
 *  shading field from the SOURCE KIND'S own zod default (per the file-head note).
 *  Only the kind's own subset is written; LightData's schema defaults the rest. */
function lightDataParamsFor(
  kind: 'Directional' | 'Point' | 'Spot' | 'Area',
  params: Record<string, unknown>,
): Record<string, unknown> {
  const color = params.color ?? '#ffffff';
  switch (kind) {
    case 'Directional':
      // DirectionalLight.intensity has NO zod default (a required param) — a saved
      // project always carries it; fall back to 1 if somehow absent.
      return { lightKind: 'Directional', intensity: params.intensity ?? 1, color };
    case 'Point':
      return {
        lightKind: 'Point',
        intensity: params.intensity ?? 1,
        color,
        distance: params.distance ?? 0,
        decay: params.decay ?? 2,
      };
    case 'Spot':
      return {
        lightKind: 'Spot',
        intensity: params.intensity ?? 1,
        color,
        target: params.target ?? [0, 0, 0],
        angle: params.angle ?? Math.PI / 6,
        penumbra: params.penumbra ?? 0.1,
        distance: params.distance ?? 0,
        decay: params.decay ?? 2,
      };
    case 'Area':
      return {
        lightKind: 'Area',
        intensity: params.intensity ?? 5,
        color,
        width: params.width ?? 2,
        height: params.height ?? 2,
        lookAt: params.lookAt ?? [0, 0, 0],
        ...(params.tex !== undefined ? { tex: params.tex } : {}),
      };
  }
}

export function migrateFusedLightToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 6 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const lightDataVersion = getNodeType('LightData')?.version ?? 1;

  // lightId → its split-off data node id (used to re-target shading channels).
  const dataIdByLight = new Map<string, string>();

  for (const light of Object.values(nodes)) {
    const kind = light?.type ? LIGHT_KIND_OF[light.type] : undefined;
    // AmbientLight (and every non-light node) is skipped — it never enters the loop.
    if (!kind || !light.id) continue;

    // Normalize the light through its OWN migration ladder first (reuse, not a parallel
    // copy). All four posable kinds are v1 with no ladder steps today, but keep the
    // pattern so a future light-node version migrates BEFORE the split.
    const params = normalizeRetiredParams(light.type!, light.version, {
      ...(light.params ?? {}),
    });

    const dataId = freshDataId(nodes, light.id);
    dataIdByLight.set(light.id, dataId);

    // The DATA half — the shading, no transform, no inputs. Per-kind hydrate.
    nodes[dataId] = {
      id: dataId,
      type: 'LightData',
      version: lightDataVersion,
      params: lightDataParamsFor(kind, params),
      inputs: {},
    };

    // The OBJECT half — the light converted IN PLACE (inherits the id). Owns the
    // transform, points at the data node through `data`; any pre-existing inputs are
    // kept (constraint targets, rig membership, etc. all keyed on the inherited id).
    light.type = 'Object';
    light.version = objectVersion;
    light.params = {
      position: params.position,
      rotation: params.rotation,
      scale: params.scale,
    };
    light.inputs = { ...(light.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject by
  // `params.target` (a node-id STRING) + `params.paramPath`; a LightData's own `target`
  // is a Vec3 ARRAY, so it is skipped by the `typeof === 'string'` guard (no collision).
  // position/rotation/scale channels keep target = the light id (now the Object).
  if (dataIdByLight.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdByLight.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 6 };
}

// ── v6 → v7: fused Perspective/OrthographicCamera → Object + CameraData ────
// (object↔data split, #387 Stage C · C4)
//
// The per-kind repeat, one format version after the light's. Two fused camera NODES
// collapse into ONE `CameraData` carrying a `projection` discriminator — the same call
// the light made for its four kinds, and for the same reason: every reference model
// (Blender included) treats perspective and orthographic as one camera datablock with
// a type enum, and the two nodes already share every param but `fov`/`zoom`.
//
// The Object INHERITS the camera's id, so `scene.camera` edges, `CameraSelect.cameras`
// edges, constraint targets, saved selections and transform channels all still resolve
// — only lens/aim channels re-target to the fresh CameraData (the §5 id-stability
// crux; getting it backwards silently orphans every channel).
//
// PARITY-FIRST (#387 D1): `lookAt` and `roll` move to the CameraData with the rest of
// the lens, and the Object's `rotation` is written as identity and left UNUSED by the
// camera road. Baking aim into a quaternion is exact for a STATIC pose but NOT for an
// animated one — `rotation(t)` is a non-linear function of three independently keyed
// channels whose key times need not coincide — and every prior kind's migration met a
// byte-identity gate. The shipped LightData made the same call for the same reason.
//
// Runs on RAW JSON before the schema parses. REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5;
// src/nodes/CameraData.ts; src/nodes/cameraRecompose.ts; issue #387.

/** Fused camera node TYPE → the CameraData `projection` discriminator. */
const CAMERA_PROJECTION_OF: Record<string, 'Perspective' | 'Orthographic'> = {
  PerspectiveCamera: 'Perspective',
  OrthographicCamera: 'Orthographic',
};

/** Build a camera's CameraData param bag from its fused params, hydrating each lens
 *  field from the SOURCE KIND'S own zod default. Only the kind's own subset is
 *  written; CameraData's schema defaults the rest (an orthographic source has no DoF
 *  or sensor params at all, so those are simply absent and default on parse). */
function cameraDataParamsFor(
  projection: 'Perspective' | 'Orthographic',
  params: Record<string, unknown>,
): Record<string, unknown> {
  const aim = {
    lookAt: params.lookAt ?? [0, 0, 0],
    roll: params.roll ?? 0,
  };
  switch (projection) {
    case 'Perspective':
      return {
        projection: 'Perspective',
        // ⚠️ NO `?? 45` — and this is the ONE place the light's hydrate idiom must not
        // be copied. 45 is `DEFAULT_CAMERA_POSE.fov`: exactly what the pose road
        // returns when a read FAILS. A fallback here would make "this camera's fov
        // never arrived" indistinguishable from "this camera is framed at 45°",
        // which is precisely why `CameraData.fov` is required with no zod default.
        // The fused camera's own `fov` was itself required, so a saved project always
        // carries one; if a hand-edited file does not, the absence is carried
        // faithfully and stays loud rather than being papered over here.
        ...(params.fov !== undefined ? { fov: params.fov } : {}),
        near: params.near ?? 0.01,
        far: params.far ?? 500,
        sensorSize: params.sensorSize ?? 36,
        dofEnabled: params.dofEnabled ?? false,
        focusDistance: params.focusDistance ?? 5,
        fStop: params.fStop ?? 2.8,
        focusOnTarget: params.focusOnTarget ?? false,
        ...aim,
      };
    case 'Orthographic':
      return {
        projection: 'Orthographic',
        // D5 — the ONE invented value in this migration, in exactly one place.
        // `CameraData.fov` is required (see the note above) and an orthographic
        // source never had one. It is INERT while `projection === 'Orthographic'`
        // (the recompose reads `zoom`), and it is the value a later switch to
        // perspective would land on anyway. `addPrimitives.paramsFor` does the same.
        fov: 45,
        zoom: params.zoom ?? 50,
        near: params.near ?? 0.01,
        far: params.far ?? 500,
        ...aim,
      };
  }
}

export function migrateFusedCameraToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 7 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const cameraDataVersion = getNodeType('CameraData')?.version ?? 1;

  // cameraId → its split-off data node id (used to re-target lens/aim channels).
  const dataIdByCamera = new Map<string, string>();

  for (const camera of Object.values(nodes)) {
    const projection = camera?.type ? CAMERA_PROJECTION_OF[camera.type] : undefined;
    // Every non-camera node is skipped — it never enters the loop. An ALREADY-split
    // camera is an `Object`, so it is skipped too: that is what makes this idempotent.
    if (!projection || !camera.id) continue;

    // Normalize the camera through its OWN migration ladder first (reuse, not a
    // parallel copy). Both camera kinds are v1 with no ladder steps today, but keep
    // the pattern so a future camera-node version migrates BEFORE the split —
    // splitting raw params before normalizing is the silent look-shift for old saves.
    const params = normalizeRetiredParams(camera.type!, camera.version, {
      ...(camera.params ?? {}),
    });

    const dataId = freshDataId(nodes, camera.id);
    dataIdByCamera.set(camera.id, dataId);

    // The DATA half — the lens, no pose, no inputs. Per-projection hydrate.
    nodes[dataId] = {
      id: dataId,
      type: 'CameraData',
      version: cameraDataVersion,
      params: cameraDataParamsFor(projection, params),
      inputs: {},
    };

    // The OBJECT half — the camera converted IN PLACE (inherits the id). Owns the
    // pose, points at the data node through `data`; any pre-existing inputs are kept
    // (constraint targets, rig membership, Group parenting — all keyed on the
    // inherited id). `rotation`/`scale` are written as identity because neither fused
    // camera type HAS them: aim stays on the data half (D1), so the camera road
    // ignores the Object's rotation (see cameraRecompose.ts, which drops it).
    camera.type = 'Object';
    camera.version = objectVersion;
    camera.params = {
      position: params.position,
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    };
    camera.inputs = { ...(camera.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject by
  // `params.target` (a node-id STRING) + `params.paramPath`; a CameraData's own
  // `lookAt` is a Vec3 ARRAY, so it is skipped by the `typeof === 'string'` guard —
  // the same non-collision the light relies on. position channels keep target = the
  // camera id (now the Object).
  if (dataIdByCamera.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdByCamera.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 7 };
}

// ── v7 → v8: fused BakedMesh → Object + BakedData ──────────────────────────
// (object↔data split, #388 Stage C · C5)
//
// The sixth kind, and the last node that still minted a fused pair. A baked mesh is a
// real scene object with a real pose — the TRS band is identity right after Apply
// Transform, but the mesh is first-class and re-transformable afterwards — so this is a
// SPLIT like the five before it, not a deletion.
//
// The Object INHERITS the baked mesh's id, so every consumer edge, channel `target`,
// constraint `target` and saved selection that named it still resolves with no
// re-pointing pass. Only `geometry`/`material.*` channels re-target to the data half.
//
// TWO THINGS THIS KIND DOES DIFFERENTLY FROM THE CAMERA, both because of what a baked
// mesh IS rather than any change to the recipe:
//
//   1. NOTHING IS INVENTED. The camera had to write `fov: 45` for an orthographic
//      source because `CameraData.fov` is required and an ortho camera never had one.
//      `BakedData`'s two params — `geometry` and `material` — are exactly the two the
//      fused `BakedMesh` also required with no zod default, so every source carries
//      both and each is copied across verbatim. A source somehow missing one fails to
//      parse afterwards, which is precisely what the fused node would have done: the
//      absence stays loud rather than being hydrated into a plausible wrong thing
//      (a fabricated buffer handle would resolve to nothing; a fabricated material
//      would render as the grey fallback the whole kind exists to avoid).
//
//   2. THE POSE IS HYDRATED, and here the light's `?? default` idiom IS right. All
//      three TRS params carry `BakedMesh`'s own schema defaults (identity), so a raw
//      save may legitimately omit them, and identity is a MEANINGFUL value for this
//      kind — the transform was composed into the vertices, so identity is what the
//      renderer must apply. It is not a failure sentinel the way the camera's 45 was,
//      which is the test that decides whether to hydrate at all.
//
// REF: docs/OBJECT-DATA-SPLIT-DESIGN.md §5; src/nodes/BakedData.ts (why a baked payload
//      is its own value kind and not a `MeshData`); krama K23; issue #388.

export function migrateFusedBakedMeshToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 8 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const bakedDataVersion = getNodeType('BakedData')?.version ?? 1;

  // bakedMeshId → its split-off data node id (used to re-target geometry/material
  // channels).
  const dataIdByBaked = new Map<string, string>();

  for (const baked of Object.values(nodes)) {
    // Every non-BakedMesh node is skipped — it never enters the loop. An ALREADY-split
    // baked mesh is an `Object`, so it is skipped too: that is what makes this
    // idempotent.
    if (baked?.type !== 'BakedMesh' || !baked.id) continue;

    // Normalize the baked mesh through its OWN migration ladder first (reuse, not a
    // parallel copy). `BakedMesh` is v1 with no ladder steps today, but keep the pattern
    // so a future baked-node version migrates BEFORE the split — splitting raw params
    // before normalizing is the silent look-shift for old saves.
    const params = normalizeRetiredParams('BakedMesh', baked.version, {
      ...(baked.params ?? {}),
    });

    const dataId = freshDataId(nodes, baked.id);
    dataIdByBaked.set(baked.id, dataId);

    // The DATA half — the buffer handle + the captured material, no pose, no inputs.
    // Both carried verbatim; see note 1 in the header on why neither is hydrated.
    nodes[dataId] = {
      id: dataId,
      type: 'BakedData',
      version: bakedDataVersion,
      params: { geometry: params.geometry, material: params.material },
      inputs: {},
    };

    // The OBJECT half — the baked mesh converted IN PLACE (inherits the id). Owns the
    // pose, points at the data node through `data`; any pre-existing inputs are kept
    // (constraint targets, rig membership, Group parenting — all keyed on the inherited
    // id). See note 2 on why the TRS defaults are hydrated here.
    baked.type = 'Object';
    baked.version = objectVersion;
    baked.params = {
      position: params.position ?? [0, 0, 0],
      rotation: params.rotation ?? [0, 0, 0],
      scale: params.scale ?? [1, 1, 1],
    };
    baked.inputs = { ...(baked.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-target the channels that address the DATA half. A channel names its subject by
  // `params.target` (a node-id STRING) + `params.paramPath`; position/rotation/scale
  // channels keep target = the baked mesh's id (now the Object).
  if (dataIdByBaked.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const dataId = dataIdByBaked.get(target);
      if (dataId && n.params && isDataParamPath(n.params.paramPath)) {
        n.params.target = dataId;
      }
    }
  }

  return { ...proj, formatVersion: 8 };
}

// ── v12 → v13: the imported glTF child splits (#389 Stage C · C6) ──────────────
//
// The LAST fused kind, and the only one whose predecessor does not survive the change:
// `GltfChild` is retired here rather than left coexisting, because the conformance
// machinery now requires a registered kind to name a migration that has already shipped
// (splitKinds.roads R9) — there is no honest descriptor for a split that migrated
// nothing. See src/nodes/GltfData.ts for the full argument.
//
// The Object INHERITS the child's id, so `nodeNameMap`, every clip track, every baked
// per-bone channel `target`, every constraint target and every saved selection still
// resolves with no re-pointing pass. That inheritance is load-bearing for this kind in a
// way it was not for the others: an imported child is addressed BY NAME through
// `GltfAsset.nodeNameMap`, which is a param on a different node this pass does not touch.
//
// THREE THINGS THIS KIND DOES THAT NO EARLIER PASS HAD TO:
//
//   1. THE MATERIAL SHAPE CHANGES, not just its home. The fused kind carried
//      `materials: InlineMaterialSpec[]` — one per primitive, absent for a bone. The data
//      half carries `MeshDataValue`'s shape instead: `material` (slot 0, NULLABLE) plus an
//      optional `materialSlots` table for a genuinely multi-primitive child. This is not a
//      preference: the conformance road requires a data param that survives to the
//      evaluated value under an UNCHANGED path, and `materials.0.base.color` survives to
//      nothing — the value has no `materials`.
//
//   2. AND SO THE MATERIAL CHANNELS MUST BE REWRITTEN, not merely re-targeted. A
//      `materials.<slot>.<lobe>.<field>` channel aimed at the fused child becomes a
//      `material.<lobe>.<field>` (or `materialSlots.<slot>.…`) channel aimed at the DATA
//      node. Re-targeting alone would leave every animated glTF material addressing a
//      param that does not exist — a channel that shows in the dopesheet and drives
//      nothing, which is the exact failure mode #708 catalogued. `isDataParamPath` cannot
//      express this, because it answers WHICH HALF and this also needs WHICH PATH.
//
//   3. `overridden` IS CARRIED SPARSELY. The fused schema defaulted it to three explicit
//      `false`s, so every saved child has the key; the Object's is `.optional()` and
//      sparse (mirroring `slotOverrides`). Copying it across verbatim would write a dead
//      record into every migrated Object — a format change dressed as a migration — so
//      only the components actually flagged survive, and a child nobody ever posed comes
//      out carrying no key at all. All-false and absent mean the same thing to
//      `resolveGltfChildTransform`, which reads presence per component.
//
// The POSE is hydrated with `?? default`, the light/baked idiom, and it is right here for
// the same reason it was right there: identity is a MEANINGFUL base for a glTF node whose
// own TRS was identity (`defaultTRS`), not a failure sentinel like the camera's fov 45.
//
// REF: src/nodes/GltfData.ts; src/nodes/ObjectNode.ts (`overridden`);
//      src/app/importedChild.ts (the seam every reader goes through);
//      src/core/import/gltfImportChain.ts (the producer that now emits this shape);
//      docs/OBJECT-DATA-SPLIT-DESIGN.md §5; issue #389.

/** `materials.<slot>.<rest>` → the data half's path for that slot, or null if not one. */
function gltfMaterialPath(paramPath: unknown, slotCount: number): string | null {
  if (typeof paramPath !== 'string') return null;
  const m = /^materials\.(\d+)(?:\.(.*))?$/.exec(paramPath);
  if (!m) return null;
  const slot = Number(m[1]);
  const rest = m[2];
  // A multi-primitive child keeps the full table, and `dataSlotsOnly` reads
  // `materialSlots ?? [material]` — so when the table exists it is what renders, and
  // slot 0 must address it rather than the sibling `material`. When it does not exist
  // there is only slot 0, and it is `material`.
  const head = slotCount > 1 ? `materialSlots.${slot}` : 'material';
  // A bare `materials.0` channel (the whole slot as one value) has no counterpart worth
  // inventing: the shapes differ. Dropped rather than mis-pointed — and it cannot occur,
  // since the only producer keys `<lobe>.<field>` (NPanel `fieldPath`).
  if (rest === undefined || rest === '') return null;
  // Out of range for the table we are actually writing: the channel addressed a slot the
  // child does not have. Leave it alone rather than fabricate a home for it.
  if (slotCount > 1 && slot >= slotCount) return null;
  if (slotCount <= 1 && slot !== 0) return null;
  return `${head}.${rest}`;
}

export function migrateFusedGltfChildToSplit(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 13 };

  const objectVersion = getNodeType('Object')?.version ?? 1;
  const gltfDataVersion = getNodeType('GltfData')?.version ?? 1;

  // childId → { dataId, slotCount }. The slot count decides how a material channel's
  // path is rewritten, so it has to be remembered from the mint and not re-derived.
  const splitByChild = new Map<string, { dataId: string; slotCount: number }>();

  for (const child of Object.values(nodes)) {
    // Every non-GltfChild node is skipped — it never enters the loop. An ALREADY-split
    // child is an `Object`, so it is skipped too: that is what makes this idempotent.
    if (child?.type !== 'GltfChild' || !child.id) continue;

    // Normalize through the retired ladder first (reuse, not a parallel copy). GltfChild
    // is v1 with no steps, but keep the pattern: splitting raw params before normalising
    // is the silent look-shift for old saves.
    const params = normalizeRetiredParams('GltfChild', child.version, {
      ...(child.params ?? {}),
    });

    const dataId = freshDataId(nodes, child.id);
    const materials = Array.isArray(params.materials) ? (params.materials as unknown[]) : undefined;
    const slotCount = materials?.length ?? 0;
    splitByChild.set(child.id, { dataId, slotCount });

    // The DATA half — the address plus the captured materials, no pose, no inputs.
    nodes[dataId] = {
      id: dataId,
      type: 'GltfData',
      version: gltfDataVersion,
      params: {
        assetRef: params.assetRef,
        childName: params.childName,
        // NOTHING IS INVENTED. A bone or an empty genuinely has no captured material and
        // said so by omitting the array; the data half says so with an explicit `null`.
        // Fabricating a grey here is the `BakedData` failure mode arrived at from the
        // other side — it would render as the missing-material fallback and look edited.
        material: materials?.[0] ?? null,
        ...(slotCount > 1 ? { materialSlots: materials } : {}),
      },
      inputs: {},
    };

    // The OBJECT half — the child converted IN PLACE (inherits the id). Owns the pose and
    // the override flags; points at the data node through `data`. Any pre-existing inputs
    // are kept (a fused child has none today, but a constraint or rig edge added later is
    // keyed on the inherited id and must survive).
    const overridden = (params.overridden ?? {}) as Record<string, unknown>;
    const flagged = Object.fromEntries(
      (['position', 'rotation', 'scale'] as const)
        .filter((f) => overridden[f] === true)
        .map((f) => [f, true]),
    );
    child.type = 'Object';
    child.version = objectVersion;
    child.params = {
      position: params.position ?? [0, 0, 0],
      rotation: params.rotation ?? [0, 0, 0],
      scale: params.scale ?? [1, 1, 1],
      // Sparse: a child nobody posed comes out with no key at all. See note 3 above.
      ...(Object.keys(flagged).length > 0 ? { overridden: flagged } : {}),
    };
    child.inputs = { ...(child.inputs ?? {}), data: { node: dataId, socket: 'out' } };
  }

  // Re-address the channels that named the DATA half. A channel names its subject by
  // `params.target` (a node-id STRING) + `params.paramPath`; position/rotation/scale
  // channels keep target = the child's id (now the Object) and are not touched here.
  //
  // ⚠️ This does NOT go through `isDataParamPath` like the five passes above it. That
  // predicate answers "which half owns this param", and a glTF material channel needs
  // its PATH rewritten as well — see note 2. Adding a `materials` arm to the shared
  // predicate would re-target the path without rewriting it, which is worse than
  // leaving it: the channel would resolve to a node that exists and a param that does
  // not, and nothing would say so.
  if (splitByChild.size > 0) {
    for (const n of Object.values(nodes)) {
      const target = n.params?.target;
      if (typeof target !== 'string') continue;
      const split = splitByChild.get(target);
      if (!split || !n.params) continue;
      const rewritten = gltfMaterialPath(n.params.paramPath, split.slotCount);
      if (rewritten === null) continue;
      n.params.target = split.dataId;
      n.params.paramPath = rewritten;
    }
  }

  return { ...proj, formatVersion: 13 };
}

export function registerFormatMigration(fromVersion: number, fn: FormatMigration): void {
  if (formatMigrations[fromVersion]) {
    throw new Error(`Format migration already registered from v${fromVersion}`);
  }
  formatMigrations[fromVersion] = fn;
}

/**
 * Step a saved project up to the current format. `upTo` stops earlier, so a test can hold an old
 * file as it stood just before one step and check that step alone on it.
 */
export function migrateProjectFormat(raw: unknown, upTo = PROJECT_FORMAT_VERSION): unknown {
  let cur = raw;
  // #1980 — one step per version, so a v0 file takes PROJECT_FORMAT_VERSION steps. The cap only
  // stops a step that never raises the version, and running out of it throws: a fixed cap of 32
  // once returned a file one step short of current, unmigrated and unreported.
  let steps = 0;
  for (;;) {
    const obj = cur as { formatVersion?: number };
    if (typeof obj?.formatVersion !== 'number') break;
    if (obj.formatVersion >= Math.min(upTo, PROJECT_FORMAT_VERSION)) break;
    if (steps++ >= PROJECT_FORMAT_VERSION) {
      throw new Error(
        `Project format ladder did not reach v${PROJECT_FORMAT_VERSION} in ${PROJECT_FORMAT_VERSION} steps: stuck at v${obj.formatVersion}`,
      );
    }
    const step = formatMigrations[obj.formatVersion];
    if (!step) {
      throw new Error(
        `No migration registered for project formatVersion ${obj.formatVersion} → ${obj.formatVersion + 1}`,
      );
    }
    cur = step(cur);
  }
  return cur;
}

/**
 * Walk every node in a (post-format-migration) project and step each one to
 * its registered version using its node-type's migration ladder.
 */
export function migrateNodes(project: Project): Project {
  // #1557 — an instance of one of the graph's own templates has a type no one has registered while
  // the file is read: its definition node defines it when the graph reaches the DAG store. Its
  // type declares nothing a saved version could predate, so it is taken as saved. A definition's
  // body is nodes of built-in types like any other, and steps up the same ladder.
  const templateTypes = new Set<string>();
  for (const node of Object.values(project.state.nodes)) {
    const type = templateDefinitionOf(node)?.type;
    if (typeof type === 'string') templateTypes.add(type);
  }
  const migrate = (node: Node) => (templateTypes.has(node.type) ? node : migrateOneNode(node));
  const migratedNodes: Record<string, Node> = {};
  for (const [id, node] of Object.entries(project.state.nodes)) {
    migratedNodes[id] = migrateTemplateBody(migrate(node), migrate);
  }
  return {
    ...project,
    state: { ...project.state, nodes: migratedNodes },
    nodeVersions: snapshotCurrentNodeVersions(migratedNodes),
  };
}

type RawDefinition = { type?: unknown; body?: { nodes?: Record<string, Node> } };
const templateDefinitionOf = (node: Node): RawDefinition | undefined =>
  node.type === TEMPLATE_DEFINITION_TYPE
    ? (node.params as { definition?: RawDefinition } | undefined)?.definition
    : undefined;

/** A definition node with every node of its body stepped up its ladder; any other node as it is. */
function migrateTemplateBody(node: Node, migrate: (n: Node) => Node): Node {
  const definition = templateDefinitionOf(node);
  const body = definition?.body?.nodes;
  if (!definition || !body) return node;
  const nodes = Object.fromEntries(Object.entries(body).map(([k, n]) => [k, migrate(n)]));
  const params = node.params as Record<string, unknown>;
  return {
    ...node,
    params: { ...params, definition: { ...definition, body: { ...definition.body, nodes } } },
  };
}

function migrateOneNode(node: Node): Node {
  const def = getNodeType(node.type);
  // #1243 — a type retired with the old imported-file structure is passed through as saved, so the
  // load reaches the door that refuses the project by name (`refuseOldImports`), rather than
  // failing here on a type nothing registers.
  if (!def && RETIRED_NODE_TYPES.includes(node.type)) return node;
  if (!def) {
    throw new Error(
      `Cannot migrate node ${node.id}: unknown type "${node.type}". Register the type before loading.`,
    );
  }
  let working = node;
  let safety = 64;
  while (safety-- > 0) {
    if (working.version >= def.version) break;
    const step = def.migrations?.[working.version];
    if (!step) {
      throw new Error(`No migration for ${def.type} v${working.version} → v${working.version + 1}`);
    }
    working = {
      ...working,
      version: working.version + 1,
      params: step(working.params),
    };
  }
  return working;
}

// ── v8 → v9: ParamDriver's two source sockets become one (#609) ────────────
// `in: Number` + `inVec: Vector3` were one logical role the socket model could not
// describe, so a bind wired whichever matched the target's type. `in` now accepts
// either, and `inVec` is gone from the declaration.
//
// A socket id is a PERSISTED binding key — unlike a `TypeDescriptor`, which is code —
// so this cannot ride the per-node ladder: `def.migrations[v]` receives only
// `oldParams` and has no way to reach `inputs`. It has to happen here, on raw JSON,
// before `ProjectSchema.parse`.
//
// IDEMPOTENT and non-destructive: a driver with no `inVec` is untouched, and a driver
// that somehow carries BOTH keeps `inVec` — that is the binding the old evaluate would
// have chosen, since the Vector3 road won whenever it was wired. Preserving the old
// precedence is the whole job; picking the other one would silently re-point a live
// driver at a different source node.
export function migrateDriverInVecToIn(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 9 };

  for (const node of Object.values(nodes)) {
    if (node?.type !== 'ParamDriver' || !node.inputs) continue;
    const vec = node.inputs['inVec'];
    if (vec === undefined) continue;
    node.inputs['in'] = vec;
    delete node.inputs['inVec'];
  }

  return { ...proj, formatVersion: 9 };
}

function snapshotCurrentNodeVersions(nodes: Record<string, Node>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const node of Object.values(nodes)) {
    out[node.type] = Math.max(out[node.type] ?? 0, node.version);
  }
  return out;
}

// ── v9 → v10: drop the eager bake's unauthored channels (#915) ─────────────
// `bakeClipOntoRig` gave EVERY bone a `KeyframeChannelVec3` at bind time — 46 of
// them for 23 bones in `Robot-Walk.basher`, not one authored by anybody. #889
// deleted that bake and made a channel appear only when something is authored
// into it; #913 then taught the mint to carry the source clip's TIME DOMAIN as a
// Cycles modifier. Neither reaches a channel that is ALREADY in a saved file.
//
// Those channels carry no modifier, so they HOLD past the clip's duration where
// the clip they were copied from WRAPS. Measured on `Robot-Walk.basher`: 46
// channels, 0 with modifiers, and `t = 1.98` ≠ `t = 1.98 + duration` on every
// bone — the whole rig plays its walk once and then stands still for the rest of
// the timeline. It was invisible for the life of the feature because it was
// UNIFORM: a rig that stops as a unit reads as "the clip ended", and only #889
// making the population mixed (one edited bone freezing beside 22 walking ones)
// put a control group in the frame.
//
// This is #889's own rule applied retroactively rather than a new mechanism: a
// channel nobody authored should not exist, and a bone without one is served by
// the clip band, where looping is already correct. Measured over all 23 bones at
// 4 out-of-range times, DELETING the 46 and adding Cycles to the 46 agree to
// 5.7e-14 — behaviourally the same fix. Deleting is chosen because it leaves no
// duplicate behind to go stale against its source, which is the defect #889
// exists to remove.
//
// ─────────────────────────────────────────────────────────────────────────
// 🔴 WHAT MAKES THIS SAFE IS THE PREDICATE, NOT THE VERSION BUMP
// ─────────────────────────────────────────────────────────────────────────
// "Which of my channels were authored" is the question a pre-#889 file was
// thought to be unable to answer about itself. It can — by CONTENT rather than
// by a flag it does not carry. Re-derive the channel from the clip that drives
// its bone (the same one walk the mint and the read band use) and keep any
// channel that differs from that derivation in ANY field:
//
//   - a hand-edited bone keeps its edit, because its keys no longer match;
//   - a bone whose extend / blend / order / mute / weight / modifier stack was
//     touched keeps it, because those no longer match the bake's defaults;
//   - a key carrying a bézier handle keeps it, because the bake wrote exactly
//     `{time, value, easing}` and nothing else.
//
// Every comparison is EXACT — measured, a 1e-9 difference on one key of one
// channel is enough to keep that channel.
//
// AND IT FAILS TOWARD KEEPING. Anything unrecognised, unparseable, scale-domain,
// or without a bound clip is left alone. The cost of keeping a frozen channel is
// the bug this fixes and it stays visible; the cost of dropping an authored one
// is a director's work, silently. Every channel kept for a reason other than
// "somebody edited its keys" is counted and reported (V38, no silent loss), so a
// project this does not fully migrate says so rather than looking done.
//
// REF: src/app/animate/boundClipsForAsset.ts (the ONE edge walk — imported
//        rather than re-implemented, because a second copy of it is two answers
//        to "which clip drives this bone" that diverge silently);
//      the clone rig's clip-seeded mint (`seedKeysFromClip`, retired with the
//        clone road's character half, #1053), the derivation this mirrored
//        key-for-key, including the radians→degrees boundary;
//      agent/mutators/builders/bakeChannelOps.ts (gone in #1053; at 15c170c4) (the node shape + the
//        `easing: 'linear'` the bake stamps); issues #915, #913, #889, #877.

/** The eager bake's value for every non-keyframe field. A channel deviating in
 *  any of them was touched by somebody. `undefined` counts as a match: an absent
 *  field and a field at its schema default parse to the same channel. */
const EAGER_CHANNEL_FIELDS: Readonly<Record<string, unknown>> = {
  mute: false,
  solo: false,
  weight: 1,
  blendMode: 'replace',
  order: 0,
  extendBefore: 'hold',
  extendAfter: 'hold',
};

/** Exactly the keys `bakeChannelOpsForBone` writes on one keyframe. A key with
 *  more than these carries authoring the bake cannot have produced. */
const EAGER_KEY_FIELDS = ['easing', 'time', 'value'] as const;

/** The `KeyframeChannelVec3` version whose param shape the predicate below
 *  compares against.
 *
 *  🔴 THIS PASS RUNS ON RAW JSON, BEFORE `migrateNodes`, so it sees params in
 *  whatever shape the file was SAVED in — not the shape the registry describes.
 *  A v1 channel is a different vocabulary: it carries `cyclesBefore` /
 *  `cyclesAfter`, which the node ladder later folds into a Cycles modifier. The
 *  predicate does not read those keys, so a v1 channel with a director's cycling
 *  set up would look untouched and be dropped, discarding it.
 *
 *  So anything not at this exact version is KEPT. The literal (rather than a
 *  registry lookup) keeps this pass registry-free like every format migration
 *  above it, and `migrations.test.ts` pins it to the registered version so a
 *  future node bump reds instead of silently widening what gets deleted. */
const EAGER_CHANNEL_NODE_VERSION = 2;

function isDefaultedEmpty(v: unknown): boolean {
  return v === undefined || (Array.isArray(v) && v.length === 0);
}

/** Why a channel was kept — reported so a partly-migrated project says so. */
type KeepReason = 'edited-keys' | 'edited-channel' | 'no-bound-clip' | 'not-baked-shape';

/**
 * Is this channel bit-identical to what the eager bake wrote, and nothing more?
 *
 * Returns null when it is (⇒ safe to drop), or the reason it was kept.
 */
function eagerChannelKeepReason(
  node: RawNode,
  nodeId: string,
  nodes: Readonly<Record<string, GraphNodeLike>>,
): KeepReason | null {
  const p = node.params;
  if (!p) return 'not-baked-shape';
  // Saved in a param vocabulary this predicate does not read — see the constant.
  if (node.version !== EAGER_CHANNEL_NODE_VERSION) return 'not-baked-shape';
  const { assetRef, childName, paramPath } = p as Record<string, unknown>;
  if (typeof assetRef !== 'string' || typeof childName !== 'string') return 'not-baked-shape';
  // Scale was never eager-baked: `AnimationClipParams.keyframes` carries none.
  if (paramPath !== 'position' && paramPath !== 'rotation') return 'not-baked-shape';
  // The bake's ids are content-addressed one way. A channel sitting under a
  // different id, or aimed at a different bone node, came from somewhere else.
  if (nodeId !== gltfChannelDagId(assetRef, childName, paramPath)) return 'not-baked-shape';
  if (p.target !== gltfChildDagId(assetRef, childName)) return 'not-baked-shape';
  if (node.inputs && Object.keys(node.inputs).length > 0) return 'not-baked-shape';
  // The emitter's own deterministic label. No surface renames a channel today,
  // so this closes the hole rather than catching a known case — but a rename IS
  // authoring, and a predicate that ignored the field would delete it if one
  // ever ships.
  if (p.name !== `${childName} — ${paramPath}`) return 'edited-channel';

  for (const [field, expected] of Object.entries(EAGER_CHANNEL_FIELDS)) {
    const actual = p[field];
    if (actual !== undefined && actual !== expected) return 'edited-channel';
  }
  // A modifier stack, a per-axis override, or a per-axis extend is authoring by
  // definition — and an existing Cycles modifier means this channel is ALREADY
  // correct and must not be removed for being so.
  if (!isDefaultedEmpty(p.modifiers)) return 'edited-channel';
  if (!isDefaultedEmpty(p.axisModifiers)) return 'edited-channel';
  if (!isDefaultedEmpty(p.axisExtend)) return 'edited-channel';

  const saved = p.keyframes;
  if (!Array.isArray(saved)) return 'not-baked-shape';

  // The derivation, key for key. Same walk, same order, same unit conversion as
  // the mint — a second implementation of any of the three would compare unequal
  // for reasons that have nothing to do with authoring.
  for (const clip of boundClipsForAsset(nodes, assetRef)) {
    const index = boneIndexOf(clip, childName);
    if (index === null) continue;
    const mine = (clip.params.keyframes ?? []).filter((k) => k.bone === index);
    if (mine.length === 0) continue;
    const sorted = mine.slice().sort((a, b) => a.time - b.time);
    if (saved.length !== sorted.length) return 'edited-keys';
    for (let i = 0; i < sorted.length; i++) {
      const key = saved[i] as Record<string, unknown> | undefined;
      if (!key || typeof key !== 'object') return 'not-baked-shape';
      const present = Object.keys(key).sort();
      if (present.length !== EAGER_KEY_FIELDS.length) return 'edited-keys';
      if (present.some((k, j) => k !== EAGER_KEY_FIELDS[j])) return 'edited-keys';
      // #877 — the bake stamps 'linear' explicitly. A key without it parses to
      // the schema's 'cubic', which is a different curve and not this bake's.
      if (key.easing !== 'linear') return 'edited-keys';
      if (key.time !== sorted[i].time) return 'edited-keys';
      const want = paramPath === 'rotation' ? radVec3ToDeg(sorted[i].rotation) : sorted[i].position;
      const got = key.value;
      if (!Array.isArray(got) || got.length !== 3) return 'edited-keys';
      for (let a = 0; a < 3; a++) if (got[a] !== want[a]) return 'edited-keys';
    }
    return null;
  }
  // No clip drives this bone, so this channel cannot be a copy of one. It is
  // either `bakeGltfChannel`'s edit-time output or a base-pose seed — authored
  // either way, and removing it would delete motion with no source to fall to.
  return 'no-bound-clip';
}

export function migrateDropUnauthoredEagerChannels(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 10 };

  const graph = nodes as unknown as Readonly<Record<string, GraphNodeLike>>;
  const dropped: string[] = [];
  const kept: Record<KeepReason, number> = {
    'edited-keys': 0,
    'edited-channel': 0,
    'no-bound-clip': 0,
    'not-baked-shape': 0,
  };
  let examined = 0;

  for (const [id, node] of Object.entries(nodes)) {
    if (node?.type !== 'KeyframeChannelVec3') continue;
    examined++;
    const reason = eagerChannelKeepReason(node, id, graph);
    if (reason === null) dropped.push(id);
    else kept[reason]++;
  }

  for (const id of dropped) delete nodes[id];

  if (dropped.length > 0 || kept['edited-keys'] > 0 || kept['edited-channel'] > 0) {
    const keptTotal = examined - dropped.length;
    console.warn(
      `[migrateDropUnauthoredEagerChannels] examined ${examined} bone channels: dropped ` +
        `${dropped.length} that were bit-identical copies of the clip driving them (#915 — ` +
        `they held past the clip's end instead of looping; those bones are now served by the ` +
        `clip band, which loops). Kept ${keptTotal}: ` +
        `${kept['edited-keys']} with edited keys, ${kept['edited-channel']} with an edited ` +
        `channel setting, ${kept['no-bound-clip']} with no clip driving the bone, ` +
        `${kept['not-baked-shape']} not in the bake's shape.`,
    );
  }

  return { ...proj, formatVersion: 10 };
}

// ── v10 → v11: drop the dead `time` binding on a saved AnimationClip (#920) ──
// `AnimationClipNode` used to declare a `Time` input and return a snapshot POSE at
// that instant, and the three import chains plus the motion generator each wired a
// `TimeSource` into it. #920 made the node time-free: it returns the clip, and
// sampling belongs to the consumer, which is the only party holding a `Time`.
//
// 🔴 A DEAD BINDING HERE IS NOT AN INERT ONE, WHICH IS WHAT MAKES THIS A MIGRATION
// RATHER THAN HOUSEKEEPING. The v8 → v9 driver step above exists because a binding on
// a retired socket VANISHES on load. This one does the opposite: the evaluator
// resolves `Object.entries(node.inputs)` — the node's own saved bindings — not the
// definition's declared inputs. So the edge is still walked, the `TimeSource` is still
// evaluated, and its hash still lands in the node's cache key. `AnimationClip` is
// `pure`, so nothing else in the key moves per frame; the stale edge is the only thing
// that does.
//
// Measured on a two-node graph over ten frames, with the edge and without:
//
//   stale edge -> 10 new cache entries    (a fresh evaluation every frame)
//   clean      ->  1 new cache entry      (evaluated once, then cached)
//
// So a project saved before #920 gets none of its benefit and pays an unbounded cache
// instead — strictly worse than the pose it used to compute. Dropping the binding is
// the whole fix: nothing else on the node changes, and the `TimeSource` itself is the
// project's shared clock (`n_time`), read by many other nodes, so it is left alone.
export function migrateDropAnimationClipTimeEdge(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 11 };

  let dropped = 0;
  for (const node of Object.values(nodes)) {
    if (node?.type !== 'AnimationClip' || !node.inputs) continue;
    if (node.inputs['time'] === undefined) continue;
    delete node.inputs['time'];
    dropped++;
  }

  if (dropped > 0) {
    console.warn(
      `[migrateDropAnimationClipTimeEdge] dropped ${dropped} dead \`time\` binding(s) from ` +
        `saved AnimationClip nodes (#920 — the node no longer samples, and the evaluator ` +
        `follows a node's own bindings, so each one was re-evaluating the clip every frame).`,
    );
  }

  return { ...proj, formatVersion: 11 };
}

/**
 * v11 → v12 (#930) — the clip `loop` becomes one tri-state vocabulary.
 *
 * ── WHY A MIGRATION AND NOT JUST A NEW DEFAULT ────────────────────────────
 * `loop` is persisted, so changing the SCHEMA DEFAULT is not safe by
 * construction the way changing what an importer writes is: any stored project
 * whose params omit the key currently loads as cycling on one carrier and
 * holding on the other, and would silently begin doing something else. This
 * pass writes the value every stored clip is ALREADY behaving as, so the new
 * default only ever decides what a newly created clip does.
 *
 * ── THE TWO MAPPINGS, AND WHY THEY DIFFER ─────────────────────────────────
 * `AnimationClip.loop` was a BOOLEAN whose `true` selected cycle-WITH-OFFSET on
 * position (`clipExtendRules`), so `true` becomes `cycle-offset` and not
 * `cycle`. Mapping it to plain `cycle` would quietly take the travel out of
 * every stored walk — the character would moonwalk on the spot.
 *
 * An ABSENT value on this carrier maps to `cycle-offset` too, because the old
 * schema default was `true` and every reader agreed with it (`?? true`,
 * `!== false`). Mapping absent to the NEW default would be the silent change
 * this migration exists to prevent.
 *
 * `TransformClip.loop` was `'loop' | 'clamp'`, and folding time replays
 * identical frames — that IS cycle-in-place — so `'loop'` becomes `cycle` and
 * `'clamp'` becomes `hold`, with absent following its old default of `'clamp'`.
 * No behaviour moves on that carrier at all; it is a rename.
 */
export function migrateClipLoopToTriState(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 12 };

  let animationClips = 0;
  let transformClips = 0;

  for (const node of Object.values(nodes)) {
    const params = node?.params as Record<string, unknown> | undefined;
    if (!params) continue;

    if (node.type === 'AnimationClip') {
      // `!== false` and not `=== true`: absent must follow the OLD default,
      // which was `true`. Reading it positively would flip every project that
      // never wrote the key.
      params.loop = params.loop !== false ? 'cycle-offset' : 'hold';
      animationClips++;
    } else if (node.type === 'TransformClip') {
      // `=== 'loop'` and not `!== 'clamp'`: absent must follow THIS carrier's
      // old default, which was `'clamp'`. The two carriers defaulted opposite
      // ways, so the two reads are deliberately opposite too — writing them the
      // same way is the mistake that looks tidiest.
      params.loop = params.loop === 'loop' ? 'cycle' : 'hold';
      transformClips++;
    }
  }

  if (animationClips > 0 || transformClips > 0) {
    console.warn(
      `[migrateClipLoopToTriState] wrote an explicit loop mode on ${animationClips} ` +
        `AnimationClip and ${transformClips} TransformClip nodes (#930). Each keeps the ` +
        `behaviour it had: a looping AnimationClip becomes 'cycle-offset' (it travelled, ` +
        `and plain 'cycle' would take the travel away), a looping TransformClip becomes ` +
        `'cycle' (folding time already replayed identical frames).`,
    );
  }

  return { ...proj, formatVersion: 12 };
}

// ── v13 → v14: a material names its layers (#1062) ─────────────────────────
//
// `mapUvSets: { albedo: 1 }` → `mapUvLayers: { albedo: 'UVMap.001' }`, and
// `geometry.vertexColors: true` → `geometry.colorLayer: 'Color'`. The names are the ones an import
// writes onto the mesh's layer list, so a migrated material asks for the layer it has always been
// drawing (`attributes.ts`, grounded in `ref/GROUND_TRUTH_BLENDER_ATTRIBUTE_NAMING.md`).
//
// 🔑 RECOGNISED BY SHAPE, NOT BY NODE TYPE. Sixteen node types declare a `material` param, an
// override carries a partial one, and nothing stops the next one from nesting it somewhere new. A
// walk that enumerated types would silently skip whichever it had not heard of — and a skipped
// material is exactly the silent wrong picture this change exists to remove. So the pass rewrites
// any object carrying the old keys, wherever it sits in a node's params.
//
// A `vertexColors: false` becomes ABSENT rather than a name, because that is what it meant: this
// material asks for no colour. Only `true` names one.
export function migrateMaterialLayerNames(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, { params?: unknown }> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 14 };

  let namedSlots = 0;
  let namedColours = 0;

  const rewrite = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) rewrite(entry);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const obj = value as Record<string, unknown>;

    const sets = obj.mapUvSets;
    if (sets !== null && typeof sets === 'object' && !Array.isArray(sets)) {
      const named: Record<string, string> = {};
      for (const [slot, set] of Object.entries(sets as Record<string, unknown>)) {
        // A non-integer or negative entry named no set that could be read, so it names no layer
        // either — dropped, exactly as the parse that read it dropped it.
        if (typeof set === 'number' && Number.isInteger(set) && set >= 0) {
          named[slot] = uvLayerName(set);
          namedSlots++;
        }
      }
      delete obj.mapUvSets;
      if (Object.keys(named).length > 0) obj.mapUvLayers = named;
    }

    const geometry = obj.geometry;
    if (geometry !== null && typeof geometry === 'object' && !Array.isArray(geometry)) {
      const lobe = geometry as Record<string, unknown>;
      if ('vertexColors' in lobe) {
        if (lobe.vertexColors === true) {
          lobe.colorLayer = COLOR_LAYER;
          namedColours++;
        }
        delete lobe.vertexColors;
      }
    }

    for (const nested of Object.values(obj)) rewrite(nested);
  };

  for (const node of Object.values(nodes)) rewrite(node?.params);

  if (namedSlots > 0 || namedColours > 0) {
    console.warn(
      `[migrateMaterialLayerNames] named ${namedSlots} per-map UV set(s) and ${namedColours} ` +
        `colour layer(s) (#1062). A slot that sampled set n now names the layer that set arrives ` +
        `under, and a material that asked for vertex colours now names '${COLOR_LAYER}'.`,
    );
  }

  return { ...proj, formatVersion: 14 };
}

/**
 * v14 → v15 (#1203) — an armature Object carries its pose as an `action` edge.
 *
 * Before this version the armature band chose a rig's pose by a rule: "the one `AnimationClip`
 * wired to its skeleton; none or several, and it rests". The pose now lives on the Object, as an
 * armature Object carries its action in Blender, so a deform pointed at the Object can read it
 * (#393). This pass writes the old rule down as the edge: an Object whose `data` is a `Skeleton`
 * with exactly one clip wired to it, and no action yet, gets that clip as its action. With none or
 * several, nothing is wired and the rig rests — exactly what it did before.
 *
 * Its OWN format version for the reason every step above owns one: a project saved at v14 would
 * never re-run an earlier pass, and without it every saved rig would stop playing on load, because
 * the band no longer reads the rule.
 */
export function migrateSkeletonObjectAction(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 15 };

  const single = (binding: RawRef | RawRef[] | undefined): string | undefined =>
    Array.isArray(binding) ? binding[0]?.node : binding?.node;
  const clipsBySkeleton = new Map<string, string[]>();
  for (const [id, node] of Object.entries(nodes)) {
    if (node?.type !== 'AnimationClip') continue;
    const skeleton = single(node.inputs?.skeleton);
    if (skeleton === undefined) continue;
    clipsBySkeleton.set(skeleton, [...(clipsBySkeleton.get(skeleton) ?? []), id]);
  }

  let wired = 0;
  for (const node of Object.values(nodes)) {
    if (node?.type !== 'Object' || node.inputs?.action !== undefined) continue;
    const data = single(node.inputs?.data);
    if (data === undefined || nodes[data]?.type !== 'Skeleton') continue;
    const clips = clipsBySkeleton.get(data) ?? [];
    if (clips.length !== 1) continue;
    node.inputs = { ...node.inputs, action: { node: clips[0], socket: 'out' } };
    wired++;
  }

  if (wired > 0) {
    console.warn(
      `[migrateSkeletonObjectAction] wired ${wired} armature Object(s) to the one clip that ` +
        `posed each (#1203 — the pose now lives on the Object as its action).`,
    );
  }

  return { ...proj, formatVersion: 15 };
}

/**
 * The pose output of each node type that can have fed `Object.action` — every registered type with
 * an `AnimationClip` output, censused from the registry (#1224): `AnimationClip` and `RetargetClip`
 * have one; `MotionGenerate` has none.
 */
const POSE_OUTPUT_OF: Readonly<Record<string, string>> = {
  AnimationClip: 'pose',
  RetargetClip: 'posed',
};

/**
 * v15 → v16 (#1224) — the armature Object takes the pose wire.
 *
 * `Object.action` (an `AnimationClip`) becomes `Object.pose` (a `PosedSkeleton`), so layers and
 * computed motion can reach the rig. Each saved `action` edge is RE-POINTED to its producer's pose
 * output, not merely renamed: loading checks no socket type and the evaluator follows every saved
 * input key, so an edge renamed with `socket: 'out'` left in place would load silently and hand a
 * clip to the pose socket (#1222). A producer with no pose output (a `MotionGenerate`), or an edge
 * to a node that is gone, is dropped and counted, and the rig rests.
 *
 * Its OWN format version, as every step above: a project saved at v15 would never re-run an
 * earlier pass, and without it every saved rig would stop playing on load.
 */
export function migrateObjectActionToPose(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 16 };

  let repointed = 0;
  let dropped = 0;
  for (const node of Object.values(nodes)) {
    if (node?.type !== 'Object' || node.inputs?.action === undefined) continue;
    const { action, ...rest } = node.inputs;
    const ref = Array.isArray(action) ? action[0] : action;
    const producer = ref?.node === undefined ? undefined : nodes[ref.node]?.type;
    const socket = producer === undefined ? undefined : POSE_OUTPUT_OF[producer];
    if (ref?.node !== undefined && socket !== undefined) {
      node.inputs = { ...rest, pose: { node: ref.node, socket } };
      repointed++;
    } else {
      node.inputs = rest;
      dropped++;
    }
  }

  if (repointed > 0 || dropped > 0) {
    console.warn(
      `[migrateObjectActionToPose] re-pointed ${repointed} armature Object action edge(s) to the ` +
        `pose wire; dropped ${dropped} whose producer has no pose output (#1224).`,
    );
  }

  return { ...proj, formatVersion: 16 };
}

/**
 * #1225 — re-point every `type` node's `from` input (a clip) to `to` (the pose wire), on its
 * producer's pose output, exactly as v16 did for the armature Object: loading checks no socket type
 * and the evaluator follows every saved input key, so a rename alone would hand a clip to a pose
 * socket (#1222). A producer with no pose output (a `MotionGenerate`), or an edge to a node that is
 * gone, is dropped and counted. Returns the two counts.
 */
function repointClipInputToPose(
  nodes: Record<string, RawNode>,
  type: string,
  from: string,
  to: string,
): { repointed: number; dropped: number } {
  let repointed = 0;
  let dropped = 0;
  for (const node of Object.values(nodes)) {
    if (node?.type !== type || node.inputs?.[from] === undefined) continue;
    const { [from]: edge, ...rest } = node.inputs;
    const ref = Array.isArray(edge) ? edge[0] : edge;
    const producer = ref?.node === undefined ? undefined : nodes[ref.node]?.type;
    const socket = producer === undefined ? undefined : POSE_OUTPUT_OF[producer];
    if (ref?.node !== undefined && socket !== undefined) {
      node.inputs = { ...rest, [to]: { node: ref.node, socket } };
      repointed++;
    } else {
      node.inputs = rest;
      dropped++;
    }
  }
  return { repointed, dropped };
}

/**
 * v16 → v17 (#1225) — the retarget reads the pose wire.
 *
 * `RetargetClip.sourceClip` (an `AnimationClip`) becomes `source` (a `PosedSkeleton`), so a retarget
 * can read any motion on the wire, a character's base layer among them; the retarget answers an
 * empty clip where the edge is dropped.
 */
export function migrateRetargetSourceToPose(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 17 };
  const { repointed, dropped } = repointClipInputToPose(
    nodes,
    'RetargetClip',
    'sourceClip',
    'source',
  );
  if (repointed > 0 || dropped > 0) {
    console.warn(
      `[migrateRetargetSourceToPose] re-pointed ${repointed} retarget source edge(s) to the pose ` +
        `wire; dropped ${dropped} whose producer has no pose output (#1225).`,
    );
  }
  return { ...proj, formatVersion: 17 };
}

/**
 * v17 → v18 (#1225) — locomotion reads the pose wire.
 *
 * `LocomotionState.clip` (an `AnimationClip`) becomes `pose` (a `PosedSkeleton`); the node hands the
 * wire through as the character's pose. Where the edge is dropped, the character stands empty-posed,
 * as an unwired clip left it.
 */
export function migrateLocomotionClipToPose(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 18 };
  const { repointed, dropped } = repointClipInputToPose(nodes, 'LocomotionState', 'clip', 'pose');
  if (repointed > 0 || dropped > 0) {
    console.warn(
      `[migrateLocomotionClipToPose] re-pointed ${repointed} locomotion clip edge(s) to the pose ` +
        `wire; dropped ${dropped} whose producer has no pose output (#1225).`,
    );
  }
  return { ...proj, formatVersion: 18 };
}

/**
 * v18 → v19 (#1316) — a stored texture ref's sampler state by name.
 *
 * `wrapS`/`wrapT`/`magFilter`/`minFilter` were bare numbers, and one field held two numberings: the
 * clone road stored the file's glTF enums (10497 = REPEAT) and the native road, director uploads and
 * bakes stored three.js's constants (1000 = RepeatWrapping). Both become glTF's names. The two
 * numberings share no value (glTF: 9728–9987 and 10497/33071/33648; three: 1000–1008), so a number
 * says which it is.
 *
 * 🔑 RECOGNISED BY SHAPE, as the v13 pass is: a ref sits in a node's material maps, a baked
 * snapshot's slots, a slot table, an override, and wherever the next node puts one. Anything with a
 * string `hash`, a boolean `flipY` and a known `colorSpace` is a ref.
 *
 * A number neither table knows cannot have been written by this app. It becomes glTF's default
 * (`repeat`; a filter is dropped, which means the renderer's default) and is COUNTED in the warning
 * with its node, rather than thrown: a throw here would make the whole project unloadable over one
 * sampler setting.
 */
export function migrateSamplerNames(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, { params?: unknown }> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 19 };

  let renamed = 0;
  const unknown: string[] = [];
  const isRef = (o: Record<string, unknown>) =>
    typeof o.hash === 'string' &&
    typeof o.flipY === 'boolean' &&
    (o.colorSpace === 'srgb' || o.colorSpace === 'srgb-linear' || o.colorSpace === 'no-colorspace');
  const nameOf = (
    value: number,
    ...tables: Readonly<Record<number, string>>[]
  ): string | undefined => {
    for (const table of tables) if (table[value] !== undefined) return table[value];
    return undefined;
  };

  const rewrite = (value: unknown, nodeId: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) rewrite(entry, nodeId);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const obj = value as Record<string, unknown>;
    if (isRef(obj)) {
      for (const key of ['wrapS', 'wrapT'] as const) {
        const v = obj[key];
        if (typeof v !== 'number') continue;
        const name = nameOf(v, WRAP_NAME_OF_GLTF, WRAP_NAME_OF_THREE);
        if (name === undefined) unknown.push(`${nodeId}.${key}=${v}`);
        obj[key] = name ?? 'repeat';
        renamed++;
      }
      for (const key of ['magFilter', 'minFilter'] as const) {
        const v = obj[key];
        if (typeof v !== 'number') continue;
        let name = nameOf(v, FILTER_NAME_OF_GLTF, FILTER_NAME_OF_THREE);
        // A magnification filter is only ever nearest or linear.
        if (key === 'magFilter' && name !== 'nearest' && name !== 'linear') name = undefined;
        if (name === undefined) {
          unknown.push(`${nodeId}.${key}=${v}`);
          delete obj[key];
        } else {
          obj[key] = name;
        }
        renamed++;
      }
      return;
    }
    for (const nested of Object.values(obj)) rewrite(nested, nodeId);
  };

  for (const [id, node] of Object.entries(nodes)) rewrite(node?.params, id);

  if (renamed > 0) {
    console.warn(
      `[migrateSamplerNames] named ${renamed} texture sampler value(s) (#1316)` +
        (unknown.length > 0
          ? `; ${unknown.length} held a number neither glTF nor three.js uses and took the default: ${unknown.join(', ')}.`
          : '.'),
    );
  }
  return { ...proj, formatVersion: 19 };
}

/**
 * v19 → v20 (#1227) — a saved clip's keys become timed poses.
 *
 * `AnimationClip.keyframes` (a key per bone INDEX: `{ bone, time, position, rotation }`, rotation in
 * XYZ euler radians) becomes `poses` (`{ time, bones: { <name>: { position, quaternion } } }`), the
 * shape the clip value has carried since #1225. The conversion is `posesFromKeyframes`, the one
 * every producer of a clip uses, so a migrated clip holds exactly the poses it evaluated to before.
 *
 * An index is a position in ONE rig's bone order, so it is named through the clip's own `skeleton`
 * edge: a `Skeleton`'s `bones`, or — on a project still holding an old-structure import — a
 * `GltfSkeleton`'s joint keys on its asset's skin. A key whose index that rig does not have, and
 * every key of a clip with no rig to name it by, named no bone before either (the clip played
 * nothing there); it is dropped and COUNTED in the warning with its node, not thrown.
 */
export function migrateClipKeysToPoses(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 20 };
  const graph = nodes as unknown as Readonly<Record<string, GraphNodeLike>>;

  /** The bone names of the rig a clip's indices count against, in order; null with no such rig. */
  const boneNamesOf = (clip: GraphNodeLike): { name: string }[] | null => {
    const skeletonId = edgeTarget(clip, 'skeleton');
    const skeleton = skeletonId ? graph[skeletonId] : undefined;
    if (skeleton?.type === 'Skeleton') {
      const bones = (skeleton.params as { bones?: unknown } | undefined)?.bones;
      if (!Array.isArray(bones)) return null;
      return bones.map((b) => ({ name: String((b as { name?: unknown } | null)?.name ?? '') }));
    }
    if (skeleton?.type === 'GltfSkeleton') {
      const assetId = edgeTarget(skeleton, 'asset');
      const skins = (assetId ? (graph[assetId]?.params as { skins?: unknown }) : undefined)?.skins;
      const index = (skeleton.params as { skinIndex?: unknown } | undefined)?.skinIndex;
      const skin = Array.isArray(skins)
        ? (skins[typeof index === 'number' ? index : 0] as { jointKeys?: unknown } | undefined)
        : undefined;
      if (!Array.isArray(skin?.jointKeys)) return null;
      return skin.jointKeys.map((key) => ({ name: String(key) }));
    }
    return null;
  };

  let converted = 0;
  const dropped: string[] = [];
  for (const [id, node] of Object.entries(nodes)) {
    if (node?.type !== 'AnimationClip' || !node.params) continue;
    const params = node.params as Record<string, unknown>;
    if (!('keyframes' in params)) continue;
    const saved = Array.isArray(params.keyframes) ? params.keyframes : [];
    // Saved params are not re-parsed, so a key may lack what the schema defaulted.
    const keys: AnimationKeyframe[] = saved.map((k) => {
      const key = k as Partial<AnimationKeyframe>;
      return {
        bone: typeof key.bone === 'number' ? key.bone : -1,
        time: typeof key.time === 'number' ? key.time : 0,
        position: key.position ?? [0, 0, 0],
        rotation: key.rotation ?? [0, 0, 0],
      };
    });
    const bones = boneNamesOf(graph[id]) ?? [];
    const poses = posesFromKeyframes(keys, bones);
    const lost = keys.filter((k) => bones[k.bone] === undefined).length;
    if (lost > 0) dropped.push(`${id} (${lost} of ${keys.length})`);
    delete params.keyframes;
    params.poses = poses;
    converted++;
  }

  if (converted > 0) {
    console.warn(
      `[migrateClipKeysToPoses] ${converted} clip(s) now store timed poses by bone name (#1227)` +
        (dropped.length > 0
          ? `; keys naming no bone of the clip's rig were dropped: ${dropped.join(', ')}.`
          : '.'),
    );
  }
  return { ...proj, formatVersion: 20 };
}

/**
 * v20 → v21 (#1503) — `meta.hidden` becomes the `viewport` and `render` params.
 *
 * `meta.hidden: true` hid a node from the viewport and the render alike, so it migrates to both
 * flags off on the node types that carry them (Object, Group, Collection — `visibilityParams`), and
 * the project shows and renders exactly what it did. On any other type the flag hid no body of its
 * own (a Transform or MaterialOverride wrapper draws its children as they are; a kept clone-road
 * import is not drawn at all), so it is dropped there — and COUNTED in the warning with its node,
 * so the loss is never silent. Runs on raw JSON, before `ProjectSchema.parse`, which no longer
 * admits `meta.hidden` and would strip it unseen.
 */
export function migrateHiddenToVisibilityParams(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode & { meta?: Record<string, unknown> }> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 21 };
  const CARRIES = new Set(['Object', 'Group', 'Collection']);
  const migrated: string[] = [];
  const dropped: string[] = [];
  const next: Record<string, RawNode & { meta?: Record<string, unknown> }> = {};
  for (const [id, node] of Object.entries(nodes)) {
    if (!node?.meta || !('hidden' in node.meta)) {
      next[id] = node;
      continue;
    }
    const { hidden, ...meta } = node.meta;
    const out: RawNode & { meta?: Record<string, unknown> } = { ...node };
    if (Object.keys(meta).length > 0) out.meta = meta;
    else delete out.meta;
    if (hidden === true) {
      if (CARRIES.has(node.type ?? '')) {
        out.params = { ...(node.params ?? {}), viewport: false, render: false };
        migrated.push(id);
      } else {
        dropped.push(`${id} (${node.type})`);
      }
    }
    next[id] = out;
  }
  if (migrated.length > 0 || dropped.length > 0) {
    console.warn(
      `[migrateHiddenToVisibilityParams] ${migrated.length} hidden node(s) now off in the viewport and the render (#1503)` +
        (dropped.length > 0
          ? `; ${dropped.length} on a type with no body of its own lost a flag that hid nothing: ${dropped.join(', ')}.`
          : '.'),
    );
  }
  return { ...proj, state: { ...proj.state, nodes: next }, formatVersion: 21 };
}

/**
 * v21 → v22 (#1548) — the Solver's input leaves become named body-input leaves.
 *
 * `PrevFrame`, `SolverInput`, `PrevFrameVec` and `SolverInputVec` were one leaf type per Solver
 * input, found by the seam by type name. Each becomes `BodyInput` (Number) or `BodyInputVec`
 * (Vector3) reading the input it stood for by name — `prev`, `input`, `prevVec` (keeping its
 * `slot`), `inputVec`. The node id, its output socket (`out`) and every wire from it are
 * unchanged, so the Solver cooks the same values. Runs on raw JSON, before `ProjectSchema.parse`,
 * because the old types are no longer registered.
 */
export function migrateSolverLeavesToBodyInputs(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 22 };
  const TO: Record<string, { type: string; input: string }> = {
    PrevFrame: { type: 'BodyInput', input: 'prev' },
    SolverInput: { type: 'BodyInput', input: 'input' },
    PrevFrameVec: { type: 'BodyInputVec', input: 'prevVec' },
    SolverInputVec: { type: 'BodyInputVec', input: 'inputVec' },
  };
  let converted = 0;
  const next: Record<string, RawNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    const to = TO[node?.type ?? ''];
    if (!to) {
      next[id] = node;
      continue;
    }
    const slot = (node.params as { slot?: unknown } | undefined)?.slot;
    next[id] = {
      ...node,
      type: to.type,
      version: 1,
      params: { input: to.input, slot: typeof slot === 'number' ? slot : 0 },
    };
    converted++;
  }
  if (converted > 0) {
    console.warn(
      `[migrateSolverLeavesToBodyInputs] ${converted} Solver input leaf node(s) now read their input by name (#1548).`,
    );
  }
  return { ...proj, state: { ...proj.state, nodes: next }, formatVersion: 22 };
}

/**
 * v22 → v23 (#1668): `CameraSelect.active`, and every key of the channel cutting it, held an INDEX
 * into the switch's `cameras` wires; they become the id of the camera that index picked. Only this
 * pass can do it: it sees the wires as they were saved, and the index means nothing without them.
 *
 * The index resolves exactly as the v22 reader resolved it (`resolveCameraSelectIndex`, since gone: rounded,
 * clamped into the list), so every shot keeps the camera it showed. The cut channel becomes a text
 * channel (a step, each key held — what #1663 made every cut key do anyway) and keeps its name, its
 * gates and its place in the blend; the number-curve fields (handles, extrapolation, modifiers)
 * have no meaning on a step and are dropped. A switch with no cameras keeps an empty `active`.
 */
export function migrateCameraCutsToIds(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 23 };
  const camerasOf = new Map<string, string[]>();
  for (const [id, node] of Object.entries(nodes)) {
    if (node?.type !== 'CameraSelect') continue;
    camerasOf.set(
      id,
      asRefs(node.inputs?.cameras)
        .map((r) => r.node)
        .filter((n): n is string => typeof n === 'string'),
    );
  }
  if (camerasOf.size === 0) return { ...proj, formatVersion: 23 };
  const pick = (cameras: readonly string[], index: unknown): string => {
    if (cameras.length === 0) return '';
    if (typeof index === 'string') return index; // already an id
    const i = Math.round(typeof index === 'number' && Number.isFinite(index) ? index : 0);
    return cameras[Math.min(Math.max(i, 0), cameras.length - 1)];
  };
  let switches = 0;
  let channels = 0;
  const next: Record<string, RawNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    const cameras = camerasOf.get(id);
    if (cameras) {
      next[id] = {
        ...node,
        version: 2,
        params: { ...node.params, active: pick(cameras, node.params?.active) },
      };
      switches++;
      continue;
    }
    const p = node?.params ?? {};
    const cutCameras = typeof p.target === 'string' ? camerasOf.get(p.target) : undefined;
    if (node?.type === 'KeyframeChannelNumber' && cutCameras && p.paramPath === 'active') {
      const keys = Array.isArray(p.keyframes)
        ? (p.keyframes as { time?: unknown; value?: unknown }[])
        : [];
      const kept: Record<string, unknown> = { target: p.target, paramPath: 'active' };
      for (const k of ['name', 'mute', 'solo', 'weight', 'blendMode', 'order']) {
        if (k in p) kept[k] = p[k];
      }
      kept.keyframes = keys.map((k) => ({
        time: k.time,
        value: pick(cutCameras, k.value),
        easing: 'constant',
      }));
      next[id] = { ...node, type: 'KeyframeChannelText', version: 1, params: kept };
      channels++;
      continue;
    }
    next[id] = node;
  }
  console.warn(
    `[migrateCameraCutsToIds] ${switches} camera switch(es) and ${channels} cut channel(s) now name their cameras (#1668).`,
  );
  return { ...proj, state: { ...proj.state, nodes: next }, formatVersion: 23 };
}

/**
 * #1679 — two builds stamped v23 for different changes: the launch build for #1668 (cuts name
 * their camera), the graph build for #1559 (Lag → template). When they merged, #1668 kept v23 and
 * #1559 moved to v24, so a file the graph build saved reads as v23 while its camera switch still
 * holds an index (node version 1) and its cuts are a number channel. The ladder skips v22 → v23
 * for it, so this runs that pass here. A switch at node version 2 already names its camera — the
 * launch build's v23 — and is left alone.
 */
function finishCameraCutsForGraphV23(raw: unknown): unknown {
  const nodes = (raw as { state?: { nodes?: Record<string, RawNode> } }).state?.nodes;
  const indexSwitch = Object.values(nodes ?? {}).some(
    (n) => n?.type === 'CameraSelect' && (n.version ?? 1) < 2,
  );
  return indexSwitch ? migrateCameraCutsToIds(raw) : raw;
}

/**
 * v23 → v24 (#1559) — each Lag node becomes an instance of the built-in Lag template.
 *
 * Lag is a Solver preset now (`src/app/builtinTemplates.ts`). Each saved Lag becomes an instance
 * under the SAME id, so every wire from its `out` and every id that names it still finds it,
 * holding what the Lag held (factor, start frame, controller) and wired to what fed its `in`; its
 * body is a fresh copy of the built-in body, and the built-in definition is added once. The
 * instance computes what the Lag computed, frame for frame (`builtinTemplates.test.ts`). Runs on
 * raw JSON, before `ProjectSchema.parse`.
 */
export function migrateLagNodesToTemplate(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  const lags = Object.entries(nodes ?? {}).filter(([, n]) => n?.type === 'Lag');
  if (!nodes || lags.length === 0) return { ...proj, formatVersion: 24 };
  const definition = builtinDefinition('Lag');
  const next: Record<string, RawNode> = { ...nodes };
  let holder = 'tpl_Lag';
  for (let n = 2; next[holder]; n++) holder = `tpl_Lag_${n}`;
  next[holder] = {
    id: holder,
    type: TEMPLATE_DEFINITION_TYPE,
    version: 1,
    params: { definition, keep: false } as unknown as Record<string, unknown>,
    inputs: {},
  };
  for (const [id, lag] of lags) {
    const p = (lag.params ?? {}) as {
      factor?: unknown;
      seedFrame?: unknown;
      sourceTransform?: unknown;
    };
    const params: Record<string, unknown> = {
      locked: true,
      factor: typeof p.factor === 'number' ? p.factor : 0.2,
      seedFrame: typeof p.seedFrame === 'number' ? p.seedFrame : 0,
      in: 0,
      ...(p.sourceTransform !== undefined ? { sourceTransform: p.sourceTransform } : {}),
    };
    const { [id]: _self, ...others } = next;
    void _self;
    const ops = planTemplateInstance({ nodes: others } as never, definition, id, params);
    for (const op of ops) {
      if (op.type !== 'addNode') continue;
      next[op.nodeId] = {
        id: op.nodeId,
        type: op.nodeType,
        version: op.nodeId === id ? 1 : (getNodeType(op.nodeType)?.version ?? 1),
        params: op.params as Record<string, unknown>,
        inputs: {
          ...((op.inputs ?? {}) as Record<string, RawRef | RawRef[]>),
          ...(op.nodeId === id && lag.inputs?.in ? { in: lag.inputs.in } : {}),
        },
      };
    }
  }
  console.warn(
    `[migrateLagNodesToTemplate] ${lags.length} Lag node(s) are now instances of the built-in Lag template (#1559).`,
  );
  return { ...proj, state: { ...proj.state, nodes: next }, formatVersion: 24 };
}

/**
 * v24 → v25 (#1666) — the `Shot` and `Cut` node types are removed. A Shot tied a time range to a
 * camera, but nothing read it: what cuts the film is the camera switch's keys, which the Shots
 * panel, the viewport and the render read. Each saved Shot becomes those keys, written by the
 * panel's own `buildShotOps` — a cut to its camera at `startTime` and, at `endTime`, back to the
 * camera that was on screen there — applied in start order, so a later shot wins where two
 * overlap. A Cut only joined two Shots (its transition was never played), so it is dropped, and
 * so is any wire into a removed node. A Shot with no camera wired, or a scene with no camera
 * socket, has nothing to cut to: it is dropped and counted.
 *
 * This is the one pass that changes what a saved film shows: an agent's Shot was meant to be on
 * screen and never was. Runs on raw JSON, before `ProjectSchema.parse`.
 */
export function migrateShotsToCuts(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode>; outputs?: Record<string, RawRef> };
  };
  const nodes = proj.state?.nodes;
  const gone = new Set(
    Object.entries(nodes ?? {})
      .filter(([, n]) => n?.type === 'Shot' || n?.type === 'Cut')
      .map(([id]) => id),
  );
  if (!nodes || gone.size === 0) return { ...proj, formatVersion: 25 };

  const shots = [...gone]
    .map((id) => nodes[id])
    .filter((n) => n.type === 'Shot')
    .map((n) => ({
      cameraId: asRefs(n.inputs?.camera)[0]?.node,
      start: typeof n.params?.startTime === 'number' ? n.params.startTime : 0,
      end: typeof n.params?.endTime === 'number' ? n.params.endTime : 2,
    }))
    .sort((a, b) => a.start - b.start);
  const cuts = gone.size - shots.length;

  const kept: Record<string, RawNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    if (gone.has(id)) continue;
    const wired = Object.values(node.inputs ?? {}).some((b) =>
      asRefs(b).some((r) => gone.has(r.node ?? '')),
    );
    if (!wired) {
      kept[id] = node;
      continue;
    }
    const inputs: Record<string, RawRef | RawRef[]> = {};
    for (const [socket, binding] of Object.entries(node.inputs ?? {})) {
      if (Array.isArray(binding)) inputs[socket] = binding.filter((r) => !gone.has(r.node ?? ''));
      else if (!gone.has(binding?.node ?? '')) inputs[socket] = binding;
    }
    kept[id] = { ...node, inputs };
  }

  let state = {
    ...proj.state,
    nodes: kept,
    outputs: proj.state?.outputs ?? {},
  } as unknown as DagState;
  let made = 0;
  let dropped = 0;
  for (const shot of shots) {
    const ops = shot.cameraId
      ? buildShotOps(state, shot.start, shot.end > shot.start ? shot.end : undefined, shot.cameraId)
      : null;
    if (!ops) {
      dropped++;
      continue;
    }
    try {
      let next = state;
      for (const op of ops) next = applyOp(next, op).next;
      state = next;
      made++;
    } catch {
      dropped++;
    }
  }
  console.warn(
    `[migrateShotsToCuts] ${made} Shot(s) are now cuts on the camera switch; ${dropped} Shot(s) ` +
      `with no camera to cut to and ${cuts} Cut node(s) were dropped (#1666).`,
  );
  return { ...proj, state: { ...proj.state, nodes: state.nodes }, formatVersion: 25 };
}

// ── v25 → v26: a camera's aim becomes a Track-To (#1762, part of #487) ──────────────────────
// A camera was aimed by `lookAt` and `roll` on its lens (`CameraData`), in its parent's space.
// Each camera gains a Track-To at the bottom of its constraint stack that holds that aim: the
// look-at as its aim point in `parent` space, the roll as its own. Keys and drivers on the lens's
// `lookAt` move onto the Track-To's `aimPoint`, and those on `roll` onto its `roll`, unchanged —
// nothing is resampled, because the Track-To honours them (#1767). #1764 — the lens keeps
// neither: `lookAt` and `roll` leave every lens, worn or not, once the Track-To holds them.
//
// A camera that already had a Track-To keeps it winning: the new one sits below it, so muting the
// old one shows the authored look-at again, as it did. Its roll used to add to the lens roll
// whichever member won, so the lens roll (and any keys on it) is added to every existing member
// too.
//
// A strip placed on a camera can carry `lookAt` or `roll` inside its clip; those are not moved,
// and each such camera is LOGGED so the loss is never silent.
//
// The same step gives an orthographic camera its own frame (#478, #1760). Its lens `zoom` was
// read by nothing: the render framed it `2·tan(fov/2)·|lookAt − position|` tall, from its fov
// and its aim distance. That height becomes its `orthoScale` (Blender's `ortho_scale`, Sensor Fit
// Vertical), so the shot frames as it did; at no distance it was 2. The distance is the rest
// pose's — a keyed dolly of an orthographic camera used to change its framing and now does not.
// `zoom` leaves every lens, and keys or drivers on it are removed (they drove nothing), LOGGED.
const AIM_PATHS = new Set(['lookAt', 'roll']);

export function migrateCameraAimToTrackTo(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 26 };
  const out: Record<string, RawNode> = { ...nodes };
  const entries = Object.entries(nodes);
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number');
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const freshId = (base: string) => {
    let id = base;
    for (let i = 2; id in out; i++) id = `${base}_${i}`;
    return id;
  };

  /** #1764 — a lens without the aim it no longer holds. */
  const withoutAim = (p: Record<string, unknown>) => {
    const { lookAt: _lookAt, roll: _roll, ...rest } = p;
    void _lookAt;
    void _roll;
    return rest;
  };
  let cameras = 0;
  let movedKeys = 0;
  let droppedZoomKeys = 0;
  const stripCameras: string[] = [];
  for (const [dataId, lens] of entries) {
    if (lens?.type !== 'CameraData') continue;
    const objId = entries.find(([, n]) =>
      asRefs(n?.inputs?.data).some((r) => r.node === dataId),
    )?.[0];
    // #1760 — `zoom` → `orthoScale`, worn or not.
    const { zoom: _zoom, ...lensParams } = lens.params ?? {};
    void _zoom;
    if (lens.params?.projection === 'Orthographic') {
      const at = objId ? out[objId]?.params?.position : undefined;
      const look = lensParams.lookAt;
      const dist =
        isVec3(at) && isVec3(look)
          ? Math.hypot(look[0] - at[0], look[1] - at[1], look[2] - at[2])
          : 0;
      lensParams.orthoScale = 2 * (Math.tan((num(lensParams.fov, 45) * Math.PI) / 360) * dist || 1);
    }
    out[dataId] = { ...lens, params: withoutAim(lensParams) };
    for (const [id, n] of entries) {
      const p = n?.params;
      if (p?.paramPath !== 'zoom' || (p.target !== dataId && p.target !== objId)) continue;
      if (
        !(typeof n.type === 'string' && n.type.startsWith('KeyframeChannel')) &&
        n.type !== 'ParamDriver'
      )
        continue;
      delete out[id];
      droppedZoomKeys++;
    }
    if (!objId) continue; // a lens no camera wears aims nothing
    // #1764 — a lens with no look-at holds no aim to move: a v25 lens always carried one (its
    // schema default), so this is a camera already turned by its own rotation (a project built at
    // v26), which a Track-To aimed at a made-up point would turn away from where it looks.
    if (!isVec3(lensParams.lookAt)) continue;
    cameras++;
    const lp = lensParams;
    const roll = num(lp.roll, 0);
    const existing = entries.filter(([, n]) => n?.type === 'TrackTo' && n.params?.target === objId);
    const lowest = Math.min(0, ...existing.map(([, n]) => num(n.params?.order, 0)));
    const aimId = freshId(`${objId}_aim`);
    out[aimId] = {
      id: aimId,
      type: 'TrackTo',
      version: 1,
      params: {
        name: 'aim',
        target: objId,
        aimNode: '',
        aimBone: '',
        aimPoint: isVec3(lp.lookAt) ? lp.lookAt : [0, 0, 0],
        aimSpace: 'parent',
        up: [0, 1, 0],
        roll,
        mute: false,
        order: existing.length > 0 ? lowest - 1 : 0,
      },
      inputs: {},
    };
    for (const [ttId, tt] of existing) {
      out[ttId] = { ...tt, params: { ...tt.params, roll: num(tt.params?.roll, 0) + roll } };
    }
    out[dataId] = { ...lens, params: withoutAim(lp) };

    // Keys and drivers on the aim, addressed to the lens or the camera Object.
    const holders = new Set([dataId, objId]);
    for (const [id, n] of entries) {
      const p = n?.params;
      if (!p || !holders.has(p.target as string) || !AIM_PATHS.has(p.paramPath as string)) continue;
      const isChannel = typeof n.type === 'string' && n.type.startsWith('KeyframeChannel');
      if (!isChannel && n.type !== 'ParamDriver') continue;
      movedKeys++;
      if (p.paramPath === 'lookAt') {
        out[id] = {
          ...n,
          params: {
            ...p,
            target: aimId,
            paramPath: 'aimPoint',
            ...(p.name === 'lookAt' ? { name: 'aimPoint' } : {}),
          },
        };
        continue;
      }
      // `roll`: onto the new Track-To, and a copy onto every existing one.
      out[id] = { ...n, params: { ...p, target: aimId } };
      for (const [ttId] of existing) {
        const copyId = freshId(`${id}_${ttId}`);
        out[copyId] = { ...n, id: copyId, params: { ...p, target: ttId } };
      }
    }
    if (entries.some(([, n]) => n?.type === 'Strip' && holders.has(n.params?.target as string))) {
      stripCameras.push(objId);
    }
  }
  if (droppedZoomKeys > 0) {
    console.warn(
      `[migrateCameraAimToTrackTo] ${droppedZoomKeys} key/driver node(s) on a camera's zoom ` +
        `removed: nothing read zoom; an orthographic camera is framed by its ortho scale (#1760).`,
    );
  }
  if (cameras > 0) {
    console.warn(
      `[migrateCameraAimToTrackTo] ${cameras} camera(s) now aim by a Track-To; ${movedKeys} ` +
        `key/driver node(s) on look-at or roll moved onto it (#1762).` +
        (stripCameras.length > 0
          ? ` Strips on ${stripCameras.join(', ')} were left as they were: a look-at or roll ` +
            `inside them no longer aims the camera.`
          : ''),
    );
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: 26 };
}

// ── v26 → v27: a light is turned by its rotation or a Track-To (#1765) ─────────────────────────
// A light used to be aimed three ways, one per kind, all in WORLD space: a spot at its data's
// `target` point, an area light at its data's `lookAt` point (no roll), and a sun down its
// Object's rotation applied to −Y — or, at rotation exactly 0, from its position toward the
// world origin. Now every light is turned the way every object is: by its winning Track-To,
// else its own rotation, shining down its local −Z (Blender 5.1.1, measured for sun, spot and
// area). Each light comes across shining exactly where it shone:
//
// - Spot / area: an empty ("Spot.aim") at the old point, at the top of the scene, and a Track-To
//   at the bottom of the light's stack aimed at it, with the point as its fallback in `world`
//   space (the space the point was in, nested light or not), up +Y and no roll — the frame
//   three's `lookAt` turned an area light with. Keys and drivers on `target` / `lookAt` move onto
//   the empty's `position`, unchanged. An existing Track-To keeps winning: the new one sits below
//   it, so muting the old one shows the authored aim again, as it did.
// - Sun at rotation 0: the same, with its empty at the origin — exact however its position
//   moves — and its own rotation turned to the origin from where it stands, so muting the
//   Track-To or deleting the empty leaves it facing where it faced.
// - Sun at any other rotation: the same orientation turned a quarter turn about its own X, which
//   carries its old −Y onto its new −Z.
//
// What cannot come across exactly is never silent. A sun whose rotation is keyed, driven or
// carried by a strip keeps its keys (they hold the old axis) and is NAMED in a notice the person
// sees; no real file has one (all 8 scanned: each sun at rotation 0, no rotation channel), and
// an exact conversion is built when one does. A strip on a spot or area light (a `target` /
// `lookAt` inside its clip no longer aims anything) is logged. Both data fields go
// from every light: nothing reads them now.
const LIGHT_AIM_PATH = { Spot: 'target', Area: 'lookAt' } as const;
const LIGHT_WORD: Record<string, string> = { Directional: 'Sun', Spot: 'Spot', Area: 'Area' };
const QUARTER_TURN_ABOUT_X = quaternionFromEulerDeg([-90, 0, 0]);

export function migrateLightAimToTurn(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: 27 };
  const out: Record<string, RawNode> = { ...nodes };
  const entries = Object.entries(nodes);
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number');
  const freshId = (base: string) => {
    let id = base;
    for (let i = 2; id in out; i++) id = `${base}_${i}`;
    return id;
  };
  const onPath = (p: Record<string, unknown>, path: string) =>
    typeof p.paramPath === 'string' && (p.paramPath === path || p.paramPath.startsWith(`${path}.`));
  const isKeyOrDriver = (n: RawNode) =>
    (typeof n.type === 'string' && n.type.startsWith('KeyframeChannel')) ||
    n.type === 'ParamDriver';
  /** Key and driver nodes on `holders` writing `path` (or one of its components). */
  const keysOn = (holders: Set<string>, path: string) =>
    entries.filter(
      ([, n]) =>
        n?.params &&
        isKeyOrDriver(n) &&
        holders.has(n.params.target as string) &&
        onPath(n.params, path),
    );
  const stripOn = (holders: Set<string>) =>
    entries.some(([, n]) => n?.type === 'Strip' && holders.has(n.params?.target as string));
  // Every aim is an empty the Track-To points at (the one way a light is aimed, `lightAimOps`):
  // placed at the old WORLD point at the top of the scene, so it stays exactly where the aim was
  // whatever the light hangs from, and named after the light ("Spot.aim").
  const sceneId = (proj.state as { outputs?: { scene?: { node?: string } } }).outputs?.scene?.node;
  const addTrackTo = (
    objId: string,
    aimPoint: [number, number, number],
    kind: string,
  ): { aimId: string; nullId: string } => {
    const existing = entries.filter(([, n]) => n?.type === 'TrackTo' && n.params?.target === objId);
    const orders = existing.map(([, n]) =>
      typeof n.params?.order === 'number' ? n.params.order : 0,
    );
    const own = (nodes[objId] as { meta?: { name?: unknown } }).meta?.name;
    const nullId = freshId(`${objId}_aim_target`);
    out[nullId] = {
      id: nullId,
      type: 'Null',
      version: 1,
      params: { position: [...aimPoint], rotation: [0, 0, 0], scale: [1, 1, 1] },
      inputs: {},
      meta: { name: `${typeof own === 'string' && own ? own : LIGHT_WORD[kind]}.aim` },
    } as RawNode;
    if (sceneId && out[sceneId]) {
      const scene = out[sceneId];
      out[sceneId] = {
        ...scene,
        inputs: {
          ...scene.inputs,
          children: [...asRefs(scene.inputs?.children), { node: nullId, socket: 'out' }],
        },
      };
    }
    const aimId = freshId(`${objId}_aim`);
    out[aimId] = {
      id: aimId,
      type: 'TrackTo',
      version: 1,
      params: {
        name: 'aim',
        target: objId,
        aimNode: nullId,
        aimBone: '',
        aimPoint,
        aimSpace: 'world',
        up: [0, 1, 0],
        roll: 0,
        mute: false,
        order: existing.length > 0 ? Math.min(0, ...orders) - 1 : 0,
      },
      inputs: {},
    };
    return { aimId, nullId };
  };
  /** The rotation params that hold `q`, in the mode the Object keeps its rotation in. */
  const rotationParamsOf = (op: Record<string, unknown>, q: Quat): Record<string, unknown> => {
    const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...q), 'XYZ');
    const deg = (r: number) => (r * 180) / Math.PI;
    const write = rotationWriteOf(op as RotationModeFields, [deg(e.x), deg(e.y), deg(e.z)]);
    return { [write.paramPath]: write.value };
  };

  let lights = 0;
  let movedKeys = 0;
  const keyedSuns: string[] = [];
  const stripLights: string[] = [];
  for (const [dataId, data] of entries) {
    if (data?.type !== 'LightData') continue;
    const dp = data.params ?? {};
    const { target: _t, lookAt: _l, ...shading } = dp;
    void _t;
    void _l;
    out[dataId] = { ...data, params: shading };
    const objId = entries.find(([, n]) =>
      asRefs(n?.inputs?.data).some((r) => r.node === dataId),
    )?.[0];
    if (!objId) continue; // a light's data no Object wears shines nowhere
    const obj = nodes[objId];
    const op = obj.params ?? {};
    const holders = new Set([dataId, objId]);
    const kind = dp.lightKind;

    if (kind === 'Spot' || kind === 'Area') {
      lights++;
      const path = LIGHT_AIM_PATH[kind];
      const { nullId } = addTrackTo(objId, isVec3(dp[path]) ? dp[path] : [0, 0, 0], kind);
      // Keys and drivers on the old point move the empty, which the Track-To follows.
      for (const [id, n] of keysOn(holders, path)) {
        movedKeys++;
        const p = n.params!;
        out[id] = {
          ...n,
          params: {
            ...p,
            target: nullId,
            paramPath: (p.paramPath as string).replace(path, 'position'),
            ...(p.name === path ? { name: 'position' } : {}),
          },
        };
      }
      if (stripOn(holders)) stripLights.push(objId);
      continue;
    }
    if (kind !== 'Directional') continue; // a point light shines every way
    lights++;
    const own = resolvedQuaternionOf(op as RotationModeFields);
    const euler = own
      ? withResolvedRotation({ rotation: [0, 0, 0], ...op } as { rotation: number[] }).rotation
      : isVec3(op.rotation)
        ? op.rotation
        : [0, 0, 0];
    const rotationMoves =
      keysOn(holders, 'rotation').length > 0 ||
      keysOn(holders, 'quaternion').length > 0 ||
      stripOn(holders);
    if (rotationMoves) keyedSuns.push(objId);
    const atOrigin = euler.every((v) => v === 0);
    if (!atOrigin) {
      // Old: down rotation × (0, −1, 0). New: down rotation' × (0, 0, −1). A quarter turn about
      // the light's own X takes (0, 0, −1) to (0, −1, 0), so rotation' = rotation × that turn.
      const q = new THREE.Quaternion(...quaternionFromEulerDeg(euler as [number, number, number]));
      q.multiply(new THREE.Quaternion(...QUARTER_TURN_ABOUT_X));
      out[objId] = { ...obj, params: { ...op, ...rotationParamsOf(op, [q.x, q.y, q.z, q.w]) } };
      continue;
    }
    // A sun at rotation 0 shone from wherever it was toward the world origin, every frame: a
    // world-space Track-To at the origin, the aim every new sun comes with. Its own rotation is
    // turned there too, from where it stands, so muting the Track-To leaves it facing where it
    // faced (a sun on the origin had no direction, and keeps its rotation).
    addTrackTo(objId, [0, 0, 0], 'Directional');
    const position = isVec3(op.position) ? op.position : [0, 0, 0];
    const q = trackToQuaternion(position as [number, number, number], [0, 0, 0]);
    if (q)
      out[objId] = { ...obj, params: { ...op, ...rotationParamsOf(op, [q.x, q.y, q.z, q.w]) } };
  }
  // A sun whose rotation is keyed, driven or carried by a strip keeps its keys as they were: they
  // turned its old −Y, so it now shines a quarter turn off while they play. That changes what the
  // file shows, so it is said where the person sees it — the app's notice stack — naming each sun,
  // and the toast stays until dismissed.
  if (keyedSuns.length > 0) {
    const named = keyedSuns.map((id) => {
      const name = (nodes[id] as { meta?: { name?: unknown } }).meta?.name;
      return typeof name === 'string' && name ? `"${name}"` : `"${id}"`;
    });
    useNotificationStore.getState().notify({
      severity: 'warn',
      durationMs: 0,
      message:
        `${keyedSuns.length === 1 ? 'Sun' : 'Suns'} ${named.join(', ')}: ` +
        `${keyedSuns.length === 1 ? 'its' : 'their'} rotation keys were made when a sun shone ` +
        `down its −Y axis. Lights now shine down −Z, and the keys were kept as they were, so ` +
        `while they play ${keyedSuns.length === 1 ? 'it shines' : 'they shine'} a quarter turn ` +
        `off from before.`,
    });
  }
  if (lights > 0) {
    console.warn(
      `[migrateLightAimToTurn] ${lights} light(s) are now turned by their rotation or a Track-To; ` +
        `${movedKeys} key/driver node(s) on a spot target or area look-at moved onto it (#1765).` +
        (stripLights.length > 0
          ? ` Strips on ${stripLights.join(', ')} were left as they were: an aim inside them no ` +
            `longer turns the light.`
          : ''),
    );
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: 27 };
}

// ── v27 → v28: a child names its parent (#1824) ─────────────────────────────────────────────
//
// Until v28 a Group or an Object held its children in its own `children` list. From v28 a child
// that can name a parent does: its `parent` input reads the parent's `world`, and the parent draws
// every node whose parent input reads it (`withGatheredChildren`). What each file draws is kept:
//
//   - A child is moved only when it can take a parent input. The types are listed as they stood
//     at v28, not asked of the registry, so a later node type cannot change what this pass did.
//     Any other child (a glTF asset, a Transform, a scatter) stays wired in the list.
//   - Parenting stops putting a node in the scene (#1823): each child moved onto its parent input
//     joins the scene's own list and every collection that holds its top ancestor, appended.
//   - A node in two lists was drawn twice. The first holder in the table becomes its parent and
//     the other wires stay, so it is still drawn in both places; said in the console.
//   - A child already reading some parent's world in its parent input, and also in a list, was
//     drawn under the list's holder. The list wins, since that is where it was seen; said too.
const HOLDS_CHILDREN_AT_V28: ReadonlySet<string> = new Set(['Group', 'Object']);
const TAKES_A_PARENT_AT_V28: ReadonlySet<string> = new Set(['Group', 'Object', 'Null']);

/** The wires that held a scene object at v28, by holder type: a list, or a wrapper's one child. */
const HOLDING_SOCKETS_AT_V28: Readonly<Record<string, string>> = {
  Group: 'children',
  Object: 'children',
  Transform: 'target',
  MaterialOverride: 'target',
};

/**
 * #1823 — parenting stops putting a node in the scene: only the scene's own list and its
 * collections do. Every child this step hung by its parent input joins each list that holds its
 * top ancestor (climbing parent inputs, then the wires that still hold a node), so it is drawn
 * exactly where it was. Appended, so the lists keep their order.
 */
function linkHungChildren(out: Record<string, RawNode>, parentOf: ReadonlyMap<string, string>) {
  const refsIn = (b: unknown): RawRef[] => (Array.isArray(b) ? b : b ? [b as RawRef] : []);
  const wiredHolder = new Map<string, string>();
  for (const [id, node] of Object.entries(out)) {
    const socket = HOLDING_SOCKETS_AT_V28[node?.type ?? ''];
    if (!socket) continue;
    for (const ref of refsIn(node.inputs?.[socket])) {
      if (ref?.node && !wiredHolder.has(ref.node)) wiredHolder.set(ref.node, id);
    }
  }
  const up = (id: string): string | undefined => {
    const parent = out[id]?.inputs?.parent;
    const viaParent = !Array.isArray(parent) ? parent?.node : undefined;
    return viaParent && out[viaParent] ? viaParent : wiredHolder.get(id);
  };
  // Which membership lists hold each node, read once (a top is never one of the children added).
  const listsOf = new Map<string, Array<{ holder: string; socket: string }>>();
  for (const [holder, node] of Object.entries(out)) {
    const socket =
      node?.type === 'Scene' ? 'children' : node?.type === 'Collection' ? 'members' : null;
    if (!socket) continue;
    for (const ref of refsIn(node.inputs?.[socket])) {
      if (!ref?.node) continue;
      const at = listsOf.get(ref.node) ?? listsOf.set(ref.node, []).get(ref.node)!;
      if (!at.some((l) => l.holder === holder)) at.push({ holder, socket });
    }
  }
  const lists = (id: string) => listsOf.get(id) ?? [];
  for (const childId of parentOf.keys()) {
    let top = childId;
    const seen = new Set([top]);
    for (let next = up(top); next && !seen.has(next); next = up(top)) {
      seen.add(next);
      top = next;
    }
    for (const { holder, socket } of lists(top)) {
      const node = out[holder];
      const list = refsIn(node.inputs?.[socket]);
      if (list.some((r) => r?.node === childId)) continue;
      out[holder] = {
        ...node,
        inputs: { ...(node.inputs ?? {}), [socket]: [...list, { node: childId, socket: 'out' }] },
      };
    }
  }
}

export function migrateChildrenToParentInputs(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: PARENT_INPUTS_FORMAT };
  const out: Record<string, RawNode> = { ...nodes };
  const parentOf = new Map<string, string>();
  const twice: string[] = [];
  const repointed: string[] = [];
  for (const [holderId, holder] of Object.entries(nodes)) {
    if (!HOLDS_CHILDREN_AT_V28.has(holder?.type ?? '')) continue;
    const list = holder.inputs?.children;
    if (!Array.isArray(list)) continue;
    const kept: RawRef[] = [];
    for (const ref of list) {
      const childId = ref?.node;
      const child = childId ? nodes[childId] : undefined;
      const movable =
        !!childId &&
        ref.socket === 'out' &&
        TAKES_A_PARENT_AT_V28.has(child?.type ?? '') &&
        childId !== holderId;
      if (!movable) {
        kept.push(ref);
        continue;
      }
      if (parentOf.has(childId)) {
        twice.push(childId);
        kept.push(ref);
        continue;
      }
      parentOf.set(childId, holderId);
    }
    if (kept.length === list.length) continue;
    const inputs = { ...(out[holderId].inputs ?? {}) };
    if (kept.length > 0) inputs.children = kept;
    else delete inputs.children;
    out[holderId] = { ...out[holderId], inputs };
  }
  for (const [childId, holderId] of parentOf) {
    const child = out[childId];
    const prior = child.inputs?.parent;
    const priorNode = !Array.isArray(prior) ? prior?.node : undefined;
    if (priorNode && priorNode !== holderId) repointed.push(childId);
    out[childId] = {
      ...child,
      inputs: { ...(child.inputs ?? {}), parent: { node: holderId, socket: 'world' } },
    };
  }
  linkHungChildren(out, parentOf);
  if (twice.length > 0 || repointed.length > 0) {
    console.warn(
      `[migrateChildrenToParentInputs] ${parentOf.size} child(ren) now name their parent (#1824).` +
        (twice.length > 0
          ? ` Held by more than one parent, so still wired into the others as before: ${[...new Set(twice)].join(', ')}.`
          : '') +
        (repointed.length > 0
          ? ` Their parent input read another object, and now reads the one that drew them: ${repointed.join(', ')}.`
          : ''),
    );
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: PARENT_INPUTS_FORMAT };
}

// ── Saved constraint stacks become wired chains (#1812) ────────────────────────────
//
// A constraint named its object in `target` and took its place by `order`, with ties in node-table
// order, which is how `relationalPoseStackForTarget` reads them. Each object's stack becomes
//
//   OwnWorld → step → step → the object's `constraints` input
//
// with muted steps in place. Keys, strips and drivers on a step's settings stay on the same node.
// What a step aims at or follows stays a reference (`aimNode`, `curve`): that is what lets two
// objects aim at each other, which a wire can't, and a file holding that must keep it. A step whose
// object can't end a chain is left as it was.
//
// Two things the chain does differently from the old road, each handled so an object draws where
// it did:
//
// - A Follow Path adds the object's own position to the path point, as Blender does (#1791); the old
//   road replaced it. So the object's own position becomes zero, and the keys and drivers on it go:
//   the path overrode them, so they moved nothing, and as an offset they would.
// - The old road aimed from the followed position whatever the order, because the two wrote separate
//   bands. On a chain a step reads what is below it, as in Blender. So Follow Paths go below aims.
//
// What can't come across exactly is logged by name: a follower with a parent, whose parent's
// position now adds to the path; two or more live Follow Paths, which now compose in order where the
// top one won alone; a strip on a follower, where a position in its clip now offsets it. PR #1803's
// scan of 19 projects on disk found none of these in a real file.
const ENDS_A_CHAIN_AT_V29: ReadonlySet<string> = new Set(['Group', 'Object', 'Null']);

function followedOwnPositionsCleared(nodes: Record<string, RawNode>): Record<string, RawNode> {
  const out: Record<string, RawNode> = { ...nodes };
  const entries = Object.entries(nodes);
  // An object holding a curve with points: what `curveSamplerFor` follows. A step naming anything
  // else placed nothing and still doesn't, so its object keeps its position. #1853 — that
  // includes a curve with no points, which an older file can hold: nothing to sample.
  const isCurve = (id: unknown) => {
    const n = typeof id === 'string' ? nodes[id] : undefined;
    return asRefs(n?.inputs?.data).some((r) => {
      const data = nodes[r.node ?? ''];
      const points = (data?.params as { points?: unknown } | undefined)?.points;
      return data?.type === 'CurveData' && Array.isArray(points) && points.length > 0;
    });
  };
  const live = new Map<string, number>();
  for (const [, n] of entries) {
    if (n?.type !== 'FollowPath' || n.params?.mute === true) continue;
    const target = n.params?.target;
    if (typeof target !== 'string' || !nodes[target] || !isCurve(n.params?.curve)) continue;
    live.set(target, (live.get(target) ?? 0) + 1);
  }
  const onPosition = (p: Record<string, unknown> | undefined) =>
    typeof p?.paramPath === 'string' &&
    (p.paramPath === 'position' || p.paramPath.startsWith('position.'));
  const parented: string[] = [];
  const stacked: string[] = [];
  const stripped: string[] = [];
  let removed = 0;
  for (const [target, members] of live) {
    out[target] = { ...nodes[target], params: { ...nodes[target].params, position: [0, 0, 0] } };
    for (const [id, n] of entries) {
      if (n?.params?.target !== target || !onPosition(n.params)) continue;
      const isKey = typeof n.type === 'string' && n.type.startsWith('KeyframeChannel');
      if (!isKey && n.type !== 'ParamDriver') continue;
      delete out[id];
      removed++;
    }
    if (asRefs(nodes[target].inputs?.parent).length > 0) parented.push(target);
    if (members > 1) stacked.push(target);
    if (entries.some(([, n]) => n?.type === 'Strip' && n.params?.target === target))
      stripped.push(target);
  }
  if (live.size > 0) {
    console.warn(
      `[migrateConstraintsToChains] ${live.size} object(s) on a Follow Path now have their own ` +
        `position as an offset from the path; it is set to zero and ${removed} key/driver node(s) ` +
        `on it removed, so each draws where it did (#1791).` +
        (parented.length > 0
          ? ` Parented, so their parent's position now adds to the path: ${parented.join(', ')}.`
          : '') +
        (stacked.length > 0
          ? ` Two or more live Follow Paths, which now compose in order: ${stacked.join(', ')}.`
          : '') +
        (stripped.length > 0
          ? ` A strip is placed on them; a position inside it now offsets them: ${stripped.join(', ')}.`
          : ''),
    );
  }
  return out;
}

export function migrateConstraintsToChains(raw: unknown): unknown {
  const proj = raw as { state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: CONSTRAINT_CHAINS_FORMAT };
  const out = followedOwnPositionsCleared(nodes);
  const stacks = new Map<string, { id: string; order: number; follows: boolean }[]>();
  for (const [id, node] of Object.entries(out)) {
    if (node?.type !== 'TrackTo' && node?.type !== 'FollowPath') continue;
    const params = (node.params ?? {}) as { target?: unknown; order?: unknown };
    const target = params.target;
    if (typeof target !== 'string' || !ENDS_A_CHAIN_AT_V29.has(out[target]?.type ?? '')) continue;
    // Already on a chain: a state built at this version, passed back through the step.
    if (out[target].inputs?.constraints || node.inputs?.in) continue;
    const order = typeof params.order === 'number' ? params.order : 0;
    const member = { id, order, follows: node.type === 'FollowPath' };
    stacks.set(target, [...(stacks.get(target) ?? []), member]);
  }
  const wire = (id: string, socket: string, ref: RawRef) => {
    out[id] = { ...out[id], inputs: { ...out[id].inputs, [socket]: ref } };
  };
  for (const [objectId, stack] of stacks) {
    let ownId = `${objectId}_own_world`;
    while (out[ownId]) ownId += '_';
    out[ownId] = {
      id: ownId,
      type: 'OwnWorld',
      version: 1,
      params: { object: objectId },
      inputs: {},
    };
    let below: RawRef = { node: ownId, socket: 'world' };
    // Stable sorts, so a tie keeps node-table order and each kind keeps its own order.
    const ordered = [...stack]
      .sort((a, b) => a.order - b.order)
      .sort((a, b) => Number(b.follows) - Number(a.follows));
    for (const { id } of ordered) {
      wire(id, 'in', below);
      below = { node: id, socket: 'world' };
    }
    wire(objectId, 'constraints', below);
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: CONSTRAINT_CHAINS_FORMAT };
}

// ── v29 → v30: finish the lens strip on files saved past v26 without it (#1856) ────────────────
// The v26 step first moved a camera's aim onto a Track-To and set the lens `roll` to 0, but kept
// `lookAt` and `zoom` on the lens. It learned to frame an orthographic camera by its own
// `orthoScale` (from the old `zoom`-free framing, `2·tan(fov/2)·|lookAt − position|`) and to strip
// `lookAt`, `roll` and `zoom` only later, and a file already at v26 never ran it again. The bundled
// "Camera Path + AI Walk" example was saved in between, and boot seeds a stored copy of it once and
// never over it, so stored copies and anything saved from them keep three params the lens schema
// does not have: every door that re-creates the node (duplicate, paste, restore) refuses it.
//
// From any v26+ file those fields are inert: the aim is the Track-To the step made (or whatever
// the person turned the camera to since), and nothing reads the lens `roll` or `zoom`. So this step
// is the part the v26 step gained after: an orthographic lens with no `orthoScale` gets the frame
// it was drawn with, the three fields leave every lens, and keys or drivers on `zoom` (which drove
// nothing) are removed. Keys on `lookAt` / `roll` were already moved by the step that made the aim.
const STALE_LENS_FIELDS = ['lookAt', 'roll', 'zoom'] as const;

export function migrateStaleLensFields(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: CAMERA_LENS_STRIP_FORMAT };
  const out: Record<string, RawNode> = { ...nodes };
  const entries = Object.entries(nodes);
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number');
  const lenses: string[] = [];
  let droppedZoomKeys = 0;
  for (const [dataId, lens] of entries) {
    if (lens?.type !== 'CameraData' || !lens.params) continue;
    const p = lens.params;
    if (!STALE_LENS_FIELDS.some((k) => k in p)) continue;
    const { lookAt, roll: _roll, zoom: _zoom, ...rest } = p;
    void _roll;
    void _zoom;
    const objId = entries.find(([, n]) =>
      asRefs(n?.inputs?.data).some((r) => r.node === dataId),
    )?.[0];
    if (p.projection === 'Orthographic' && typeof p.orthoScale !== 'number') {
      const at = objId ? out[objId]?.params?.position : undefined;
      const dist =
        isVec3(at) && isVec3(lookAt)
          ? Math.hypot(lookAt[0] - at[0], lookAt[1] - at[1], lookAt[2] - at[2])
          : 0;
      const fov = typeof p.fov === 'number' && Number.isFinite(p.fov) ? p.fov : 45;
      rest.orthoScale = 2 * (Math.tan((fov * Math.PI) / 360) * dist || 1);
    }
    out[dataId] = { ...lens, params: rest };
    lenses.push(dataId);
    for (const [id, n] of entries) {
      const q = n?.params;
      if (q?.paramPath !== 'zoom' || (q.target !== dataId && q.target !== objId)) continue;
      if (
        !(typeof n.type === 'string' && n.type.startsWith('KeyframeChannel')) &&
        n.type !== 'ParamDriver'
      )
        continue;
      delete out[id];
      droppedZoomKeys++;
    }
  }
  if (lenses.length > 0) {
    console.warn(
      `[migrateStaleLensFields] ${lenses.length} camera lens(es) (${lenses.join(', ')}) lost the ` +
        `look-at, roll or zoom their schema no longer has; ${droppedZoomKeys} key/driver node(s) ` +
        `on zoom removed (#1856).`,
    );
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: CAMERA_LENS_STRIP_FORMAT };
}

// ── v30 → v31: a ComfyUI workflow node holds its workflow file (#1715) ─────────────────────────
// The node had a closed `presetId` enum (only `stylizedRealism`) and fixed sockets: `prompt`, a
// `pass-input` list of render passes, `time`, and one output `out`. It now runs the workflow FILE
// it holds (`graph`), and its sockets are that file's Basher markers. So:
//   - `presetId` goes from every workflow node.
//   - A node with no file (the preset path) gets the preset's workflow file
//     (`STYLIZED_REALISM_WORKFLOW`, the preset's template rewritten with markers). Its wires move
//     onto the file's sockets: each render pass on `pass-input` onto the input named after its
//     kind (beauty, depth, normal); `prompt` and `time` keep their names. The negative text the
//     preset read off the Prompt node is written into the file's `negative` input, as the file
//     reads it from there. A wire with no such socket (an ID pass, a second beauty) stays on
//     `pass-input`, kept and shown as broken, never dropped.
//   - Every wire read off a workflow node's `out` (a stitch, a render output) moves to the file's
//     first output: `stylized` for the preset, the first Basher output of an imported file. An
//     imported file with no Basher output keeps `out`: such a file is collected whole, and `out`
//     is that whole-workflow output (`workflowSocketsOf`).
// An imported file's own wires on `prompt` / `pass-input` are left where they are: nothing read
// them before (the compositor binds images by `imageBindings`), and they now show as broken.
const PASS_SOCKET_BY_TYPE: Record<string, string> = {
  BeautyPass: 'beauty',
  DepthPass: 'depth',
  NormalPass: 'normal',
};

export function migratePresetsToWorkflowFiles(raw: unknown): unknown {
  const proj = raw as {
    formatVersion?: number;
    state?: { nodes?: Record<string, RawNode>; outputs?: Record<string, RawRef | null> };
  };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: WORKFLOW_FILES_FORMAT };
  const out: Record<string, RawNode> = { ...nodes };
  const firstOutput = new Map<string, string | null>();
  const kept: string[] = [];
  for (const [id, node] of Object.entries(nodes)) {
    if (node?.type !== 'ComfyUIWorkflow') continue;
    const { presetId: _presetId, ...params } = node.params ?? {};
    void _presetId;
    const graph = params.graph as { apiJson?: ComfyApiJson } | null | undefined;
    if (graph?.apiJson) {
      out[id] = { ...node, params };
      firstOutput.set(id, socketsOfWorkflow(graph.apiJson).outputs[0]?.socket ?? null);
      continue;
    }
    // The preset path: the preset's file, the negative it read, the pass wires by kind.
    let apiJson = structuredClone(STYLIZED_REALISM_WORKFLOW);
    const promptRef = asRefs(node.inputs?.prompt)[0];
    const negative = promptRef?.node ? nodes[promptRef.node]?.params?.negative : undefined;
    if (typeof negative === 'string' && negative) {
      const neg = socketsOfWorkflow(apiJson).inputs.find((i) => i.socket === 'negative');
      if (neg) apiJson = writeBasherControllerValues(apiJson, { [neg.nodeId]: [negative] });
    }
    const inputs: Record<string, RawRef | RawRef[]> = { ...(node.inputs ?? {}) };
    delete inputs['pass-input'];
    const left: RawRef[] = [];
    for (const ref of asRefs(node.inputs?.['pass-input'])) {
      const socket = ref.node ? PASS_SOCKET_BY_TYPE[nodes[ref.node]?.type ?? ''] : undefined;
      if (socket && inputs[socket] === undefined) inputs[socket] = ref;
      else left.push(ref);
    }
    if (left.length > 0) {
      inputs['pass-input'] = left;
      kept.push(id);
    }
    out[id] = {
      ...node,
      params: { ...params, graph: { apiJson, meta: { ...STYLIZED_REALISM_META } } },
      inputs,
    };
    firstOutput.set(id, 'stylized');
  }
  if (firstOutput.size === 0) return { ...proj, formatVersion: WORKFLOW_FILES_FORMAT };

  const moved = (ref: RawRef): RawRef => {
    if (!ref?.node || ref.socket !== 'out' || !firstOutput.has(ref.node)) return ref;
    const to = firstOutput.get(ref.node);
    return to ? { ...ref, socket: to } : ref;
  };
  for (const [id, node] of Object.entries(out)) {
    if (!node?.inputs) continue;
    let changed = false;
    const inputs: Record<string, RawRef | RawRef[]> = {};
    for (const [socket, binding] of Object.entries(node.inputs)) {
      const next = Array.isArray(binding) ? binding.map(moved) : moved(binding);
      if (next !== binding && JSON.stringify(next) !== JSON.stringify(binding)) changed = true;
      inputs[socket] = next;
    }
    if (changed) out[id] = { ...node, inputs };
  }
  const outputs = proj.state?.outputs
    ? Object.fromEntries(
        Object.entries(proj.state.outputs).map(([k, ref]) => [k, ref ? moved(ref) : ref]),
      )
    : proj.state?.outputs;
  if (kept.length > 0) {
    console.warn(
      `[migratePresetsToWorkflowFiles] ${kept.length} workflow node(s) (${kept.join(', ')}) had a ` +
        'pass wire with no socket of its kind in the workflow file; kept on pass-input and shown ' +
        'as broken (#1715).',
    );
  }
  return {
    ...proj,
    state: { ...proj.state, nodes: out, ...(outputs ? { outputs } : {}) },
    formatVersion: WORKFLOW_FILES_FORMAT,
  };
}

// ── v31 → v32: a composition's layers become a chain (#1879) ─────────────────
// Before, `Composition.layers` was a list (0 = back) the comp composited itself. Now each Layer
// is an Image-lane operator: it reads everything behind it on `below`, and the comp reads the
// front layer on `in`. The order is kept exactly. A ref to a missing node, or to a node that is
// not a Layer, was skipped by every reader, so it is dropped. A layer listed twice, or in two
// comps, can only stand in one place on a chain: its first appearance (comps in node-table
// order) is kept and the rest are dropped. Both are reported, never silent (V38).
//
// `enabled` (true = shown) becomes `muted` (true = hidden). A key or driver on a layer's
// `enabled` is moved to `muted`, its boolean or 0/1 key values inverted.

const LAYER_MUTE_PATH = 'muted';

function invertShown(v: unknown): unknown {
  if (typeof v === 'boolean') return !v;
  if (typeof v === 'number') return 1 - v;
  return v;
}

export function migrateLayerListsToChains(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: LAYER_CHAINS_FORMAT };
  const out: Record<string, RawNode> = { ...nodes };
  const placed = new Set<string>();
  const dropped: string[] = [];
  const reused: string[] = [];

  for (const [compId, comp] of Object.entries(nodes)) {
    if (comp?.type !== 'Composition' || !comp.inputs || !('layers' in comp.inputs)) continue;
    const order: RawRef[] = [];
    for (const r of asRefs(comp.inputs.layers)) {
      const id = r.node;
      if (!id || out[id]?.type !== 'Layer') {
        dropped.push(`${compId}→${id ?? '?'}`);
        continue;
      }
      if (placed.has(id)) {
        reused.push(`${compId}→${id}`);
        continue;
      }
      placed.add(id);
      order.push({ node: id, socket: r.socket ?? 'out' });
    }
    const { layers: _layers, ...compInputs } = comp.inputs;
    void _layers;
    const top = order[order.length - 1];
    out[compId] = { ...comp, inputs: top ? { ...compInputs, in: top } : compInputs };
    for (let i = 0; i < order.length; i++) {
      const id = order[i].node!;
      const layer = out[id]!;
      const { below: _below, ...layerInputs } = layer.inputs ?? {};
      void _below;
      out[id] = {
        ...layer,
        inputs: i > 0 ? { ...layerInputs, below: order[i - 1] } : layerInputs,
      };
    }
  }

  // Every Layer, placed or not: `enabled` → `muted`.
  let renamed = 0;
  for (const [id, n] of Object.entries(out)) {
    if (n?.type !== 'Layer' || !n.params || !('enabled' in n.params)) continue;
    const { enabled, ...rest } = n.params;
    out[id] = { ...n, params: { ...rest, muted: enabled === false } };
    renamed++;
  }
  let movedKeys = 0;
  for (const [id, n] of Object.entries(out)) {
    const q = n?.params;
    if (q?.paramPath !== 'enabled' || typeof q.target !== 'string') continue;
    if (out[q.target]?.type !== 'Layer') continue;
    const isChannel = typeof n.type === 'string' && n.type.startsWith('KeyframeChannel');
    if (!isChannel && n.type !== 'ParamDriver') continue;
    const keyframes = Array.isArray(q.keyframes)
      ? (q.keyframes as Record<string, unknown>[]).map((k) => ({
          ...k,
          value: invertShown(k.value),
        }))
      : q.keyframes;
    out[id] = {
      ...n,
      params: { ...q, paramPath: LAYER_MUTE_PATH, ...(isChannel ? { keyframes } : {}) },
    };
    movedKeys++;
  }

  if (dropped.length > 0 || reused.length > 0) {
    console.warn(
      `[migrateLayerListsToChains] dropped ${dropped.length} layer ref(s) to a missing or non-Layer ` +
        `node (${dropped.join(', ')}) and ${reused.length} repeat appearance(s) of a layer already ` +
        `placed (${reused.join(', ')}) (#1879).`,
    );
  }
  if (movedKeys > 0) {
    console.warn(
      `[migrateLayerListsToChains] ${movedKeys} key/driver node(s) on a layer's enabled moved to ` +
        `muted, values inverted; ${renamed} layer(s) converted (#1879).`,
    );
  }
  return { ...proj, state: { ...proj.state, nodes: out }, formatVersion: LAYER_CHAINS_FORMAT };
}

// ── v32 → v33: a constraint step's `order` goes (#1811) ──────────────────────────────────────────
// From v29 a Track-To's or Follow Path's place is where it is wired on its object's chain (the v29
// step wired every stack in the order its `order` fields gave). After that the field only said
// where a NEW step joined, and a new step now always joins on top, as Blender adds a constraint,
// unless whoever adds it wires it lower. So the field leaves every Track-To and Follow Path, and a
// key or a driver on it (which moved nothing once the step was wired) goes with it. Nothing else
// changes: the wires, and so every stack's order, are as they were.
const ORDERED_STEP_TYPES = new Set(['TrackTo', 'FollowPath']);

export function migrateRetireConstraintOrder(raw: unknown): unknown {
  const proj = raw as { formatVersion?: number; state?: { nodes?: Record<string, RawNode> } };
  const nodes = proj.state?.nodes;
  if (!nodes) return { ...proj, formatVersion: CONSTRAINT_ORDER_RETIRED_FORMAT };
  const out: Record<string, RawNode> = { ...nodes };
  const steps = new Set<string>();
  for (const [id, n] of Object.entries(nodes)) {
    if (!ORDERED_STEP_TYPES.has(n?.type ?? '') || !n.params || !('order' in n.params)) continue;
    const { order: _order, ...rest } = n.params;
    void _order;
    out[id] = { ...n, params: rest };
    steps.add(id);
  }
  let droppedKeys = 0;
  for (const [id, n] of Object.entries(nodes)) {
    const q = n?.params;
    if (q?.paramPath !== 'order' || typeof q.target !== 'string') continue;
    if (!ORDERED_STEP_TYPES.has(nodes[q.target]?.type ?? '')) continue;
    if (
      !(typeof n.type === 'string' && n.type.startsWith('KeyframeChannel')) &&
      n.type !== 'ParamDriver'
    )
      continue;
    delete out[id];
    droppedKeys++;
  }
  if (droppedKeys > 0) {
    console.warn(
      `[migrateRetireConstraintOrder] ${droppedKeys} key/driver node(s) on a constraint's ` +
        `\`order\` removed: the wires order the chain (#1811).`,
    );
  }
  return {
    ...proj,
    state: { ...proj.state, nodes: out },
    formatVersion: CONSTRAINT_ORDER_RETIRED_FORMAT,
  };
}
