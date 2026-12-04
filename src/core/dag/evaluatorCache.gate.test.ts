// #1386 — every production walk of the graph that starts with no cache held, each with a reason.
//
// ── WHY A CENSUS AND NOT A REQUIRED PARAMETER ─────────────────────────────────────────
//
// Whether a pure node costs once per graph change or once per frame is decided by the CALLER.
// The resolvers take `cache?` optionally, so a call that omits it typechecks and reads as
// correct: one such call made the Camera Path + AI Walk example run at 6 fps (#1314), and the
// export ran the walk's whole-clip retarget three times per frame (#1318). Making `cache`
// required would force a decision at ~700 test calls and turn every forwarding resolver's
// optional parameter into a required one — churn in code that needs no cache. So the decision
// is recorded where it is made: a new production call that starts a walk with no cache reds
// here until it is listed with a reason.
//
// ── WHAT THE CENSUS SEES ──────────────────────────────────────────────────────────────
//
// `tools/gates/cacheCensus.ts` resolves every call through the TypeScript checker and
// classifies what reaches the cache parameter by its type (pass / forward / orphan / none /
// fresh). Only origins are listed below — `none`, `fresh` (a cache made inline, which dies with
// the call) and `orphan` (a maybe-undefined cache in a function that was never handed one).
// A `forward` is not a gap: the chain it belongs to starts at an origin, which is its own row.
//
// ── THE HONEST LIMIT ──────────────────────────────────────────────────────────────────
//
// A row's reason is a recorded judgement, not a measurement the test re-runs. What the test
// enforces is that the set is closed: no origin joins, leaves or multiplies silently. The
// per-frame rows are the work list, and each names the issue that decides it.
//
// REF: tools/gates/cacheCensus.ts; src/core/dag/evaluator.ts (`EvaluatorCache`, cache key);
//      issues #1314 #1315 #1318 #1385 #1386 #1389 #1394.

import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { originSites, runCacheCensus, type CacheCensus } from '../../../tools/gates/cacheCensus';

/** How often a site runs, which is what decides whether starting with nothing held costs. */
type Frequency =
  /** Once per discrete user action (click, key, menu command, drag commit) or agent tool call. */
  | 'per-action'
  /** At boot, once per load, or only through a dev/test hook. */
  | 'once'
  /** On a graph or selection change, not per frame. Each names the issue that decides it. */
  | 'per-edit'
  /** Once per render job (not per frame of it). */
  | 'per-job'
  /** Per frame or per playhead change. Each names the issue that decides it. */
  | 'per-frame'
  /** The missing cache is deliberate; `why` says what a shared one would break. */
  | 'deliberate';

interface Origin {
  /** Calls at this site (same file, enclosing function and callee). */
  count: number;
  frequency: Frequency;
  why: string;
  issue?: number;
}

const ORIGINS: Record<string, Origin> = {
  // #1718 — Regenerate reads the graph between runs, and each run moves it, so each read starts
  // its own cache: once to order the runs, once per run to record what it landed from.
  'src/app/render/regenerateWorkflow.ts · regenerateWorkflow → regenerateOrderOf': {
    count: 1,
    frequency: 'per-action',
    why: 'The Regenerate click.',
  },
  'src/app/render/regenerateWorkflow.ts · regenerateWorkflow → workflowMadeFrom': {
    count: 1,
    frequency: 'per-action',
    why: 'Once per workflow a Regenerate click runs.',
  },
  // #1717 — Generate stale shots reads the graph once to list the shots, then once per shot (the
  // runs before it move the graph, so a shot made current upstream is skipped).
  'src/app/video/shotClipActions.ts · generateStaleShots → shotsToGenerate': {
    count: 1,
    frequency: 'per-action',
    why: 'The Generate stale shots click.',
  },
  'src/app/video/shotClipActions.ts · generateShotWorkflows → madeStateOf': {
    count: 1,
    frequency: 'per-action',
    why: 'Once per shot a Generate click works through.',
  },
  'src/app/generated/generatedStill.ts · keepVariantPlan → workflowMadeFrom': {
    count: 1,
    frequency: 'per-action',
    why: 'The Keep click on a still variant: one read of the state the keep will make.',
  },
  'src/app/generated/generatedStill.ts · runStillVariants → workflowMadeFrom': {
    count: 1,
    frequency: 'per-action',
    why: 'Once per variant of a Generate click; each variant is a state of its own (its seed).',
  },
  'src/agent/mutators/builders/addModifier.ts · preconditions → canModifyGeometry': {
    count: 1,
    frequency: 'per-action',
    why: 'Mutator validation, once per add-modifier dispatch.',
  },
  'src/app/asset/bakeGeneratedClip.ts · bakeGeneratedClipOps → clipBakeStates': {
    count: 1,
    frequency: 'per-action',
    why: 'Cook or Generate click, or the motion-generate agent tool.',
  },
  'src/app/asset/cookMotionGenerations.ts · cookMotionGenerations → clipBakeStates': {
    count: 1,
    frequency: 'per-action',
    why: 'The Cook click.',
  },
  'src/app/asset/cookMotionGenerations.ts · hasStaleGenerations → clipBakeStates': {
    count: 1,
    frequency: 'per-action',
    why: 'No production caller today; its own header asks the surface that wires it to hand a cache.',
  },
  'src/app/asset/placeGeneratedMotion.ts · placeCookedMotionOps → clipBakeStates': {
    count: 1,
    frequency: 'per-action',
    why: 'Once per cook, after the clips land.',
  },
  'src/app/asset/resolveMotionGenerate.ts · pendingGenerations → clipBakeStates': {
    count: 1,
    frequency: 'per-action',
    why: 'Motion cook or the motion-generate agent tool.',
  },
  'src/app/boot.ts · boot → resolveMeshUVSpace': {
    count: 2,
    frequency: 'once',
    why: 'Two dev hooks reading the UV layout and backdrop for e2e.',
  },
  'src/app/exposeParams.ts · exposeParams → canApplyTransform': {
    count: 1,
    frequency: 'per-action',
    why: 'Only when the caller hands no answer: promoteParam, once per promote. The N panel passes the answer its selector computed through the shared UI cache (#1315).',
  },
  'src/app/operatorStack.ts · buildAddMaterialOpOps → canWearMaterial': {
    count: 1,
    frequency: 'per-action',
    why: 'The add-material click or agent tool: the accept side of the offer.',
  },
  'src/app/operatorStack.ts · buildAddModifierOps → canModifyGeometry': {
    count: 1,
    frequency: 'per-action',
    why: 'The add-modifier click or agent tool: the accept side of the offer.',
  },
  'src/app/stackEdit.ts · refusedByLane → canModifyGeometry': {
    count: 1,
    frequency: 'per-action',
    why: 'A modifier added or moved through the stack (#1816): the same accept as the add-modifier click.',
  },
  'src/app/stackEdit.ts · refusedByLane → canWearMaterial': {
    count: 1,
    frequency: 'per-action',
    why: 'A material operator added or moved through the stack (#1816): the same accept as the add-material click.',
  },
  'src/app/viewLock.ts · hasSomethingToFollow → scanForFollow': {
    count: 1,
    frequency: 'per-action',
    why: "The view-lock click: one scan to decide whether there is anything to follow. The frame loop's rescans hold a cache (#1388).",
  },
  'src/agent/critic/maskedWrites.ts · renderedValue → resolveEvaluatedParam': {
    count: 1,
    frequency: 'per-action',
    why: 'The critic checks each masked write once per agent tool result.',
  },
  'src/agent/mutators/builders/setObjectSlotMaterial.ts · slotCountOf → resolveEvaluatedMesh': {
    count: 1,
    frequency: 'per-action',
    why: 'Mutator validation, once per dispatch.',
  },
  'src/agent/tools/renderSummarizePass.ts · handler → evaluate': {
    count: 2,
    frequency: 'per-action',
    why: 'Agent render-summary tool: one evaluation per tool call.',
  },
  'src/agent/tools/dagInspect.ts · handler → sceneGraphOf': {
    count: 1,
    frequency: 'per-action',
    why: "#1716 — the agent's graph view, once per tool call: its frame-pick markers evaluate a still input's producers.",
  },
  'src/agent/tools/renderSummarizeStylized.ts · handler → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Agent render-summary tool: one evaluation per tool call.',
  },
  'src/app/CameraLookAtTarget.tsx · bindLookAtTargetOps → resolveEvaluatedTransform': {
    count: 1,
    frequency: 'per-action',
    why: "The look-at target dropdown's clear: the drawn orientation it freezes (#1760).",
  },
  'src/app/CameraLookAtTarget.tsx · bindLookAtTargetOps → resolveCameraPoseAt': {
    count: 1,
    frequency: 'per-action',
    why: "The look-at target dropdown's bind: the world point the camera looks at, seeded as the Track-To's fallback aim (#1775).",
  },
  'src/app/KeyboardShortcuts.tsx · onKey → resolveOwnTransform': {
    count: 1,
    frequency: 'per-action',
    why: 'The insert-keyframe key.',
  },
  'src/app/NPanel.tsx · takeOver → buildOverrideSlotOp': {
    count: 1,
    frequency: 'per-action',
    why: 'The slot take-over click.',
  },
  'src/agent/mutators/builders/bindSkin.ts · plan → planBindSkin': {
    count: 1,
    frequency: 'per-action',
    why: 'The agent binding a mesh to an armature: the mesh and the armature a capture reads, once per dispatch.',
  },
  'src/app/animate/addIk.ts · drawnPose → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Add › IK (Shift+I, the inspector button, or the agent verb): the drawn pose the goal is placed on.',
  },
  'src/app/animate/bakePose.ts · bakePose → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Bake Pose click or agent mutator: one evaluation per dispatch.',
  },
  'src/app/animate/dispatchApplyTransform.ts · dispatchApplyTransform → resolveEvaluatedMesh': {
    count: 1,
    frequency: 'per-action',
    why: 'Apply Transform menu or key.',
  },
  'src/app/asset/bakeGeneratedClip.ts · bakeGeneratedClipOps → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Cook or Generate click, or the motion-generate agent tool.',
  },
  // #1681 — the path fit takes a cache again, so the cook button's per-render read forwards the
  // button's shared cache; only the Cook action itself starts with none.
  'src/app/asset/fitMotionPathScale.ts · fitMotionPathScaleOps → motionPathScaleFit': {
    count: 1,
    frequency: 'per-action',
    why: 'The Cook click or the motion-generate agent tool, once per producer (#1633, #1681).',
  },
  'src/app/asset/motionPathFromCurve.ts · waypointsFromCurve → curveSamplerFor': {
    count: 1,
    frequency: 'per-action',
    why: 'Generate click or motion cook: samples the selected curve once.',
  },
  'src/app/asset/placeGeneratedMotion.ts · placeCookedMotionOps → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Placing a cooked motion after Cook or Generate.',
  },
  'src/app/asset/regenerationShift.ts · layerPose → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Motion cook: regeneration shift, once per cook.',
  },
  'src/app/asset/resolveMotionGenerate.ts · pendingGenerations → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Motion cook or the motion-generate agent tool.',
  },
  'src/app/boot.ts · boot → evaluate': {
    count: 1,
    frequency: 'once',
    why: 'DEV-only window hook for e2e.',
  },
  'src/app/boot.ts · boot → readCurveSampleAt': {
    count: 1,
    frequency: 'once',
    why: 'DEV-only window hook for e2e.',
  },
  'src/app/boot.ts · boot → resolveEvaluatedMesh': {
    count: 4,
    frequency: 'once',
    why: 'DEV-only window hooks for e2e.',
  },
  'src/app/boot.ts · boot → resolveEvaluatedParam': {
    count: 1,
    frequency: 'once',
    why: 'DEV-only window hook for e2e.',
  },
  'src/app/boot.ts · boot → resolveEvaluatedTransform': {
    count: 1,
    frequency: 'once',
    why: 'DEV-only window hook for e2e.',
  },
  'src/app/boot.ts · boot → resolveDrawnWorldTransform': {
    count: 1,
    frequency: 'once',
    why: 'DEV-only window hook for e2e.',
  },
  'src/app/boot.ts · compositeFrame → captureCompositeFrame': {
    count: 1,
    frequency: 'once',
    why: 'Dev hook for the census harness: composites one frame per call. The viewer and the export hold a cache (#1389).',
  },
  'src/app/character/framing.ts · anchorForNode → evaluate': {
    count: 1,
    frequency: 'per-action',
    why: 'Frame Selected / Frame All (key, menu or toolbar).',
  },
  'src/app/character/framing.ts · skeletonObjectBounds → collectSkeletonObjects': {
    count: 1,
    frequency: 'per-action',
    why: 'Frame Selected on a character.',
  },
  'src/app/exposeParams.ts · exposedTargetResolver → exposeParams': {
    count: 1,
    frequency: 'per-action',
    why: 'A write road asking who owns a param (resolveExposedTarget), and a channel picker built once per graph state; each evaluates only for a chain holding a material operator. The N panel and the viewport pass the shared UI cache (#1394).',
  },
  'src/app/lightBrush.ts · buildLightBrushOp → resolveRigTarget': {
    count: 1,
    frequency: 'per-action',
    why: 'A click on a mesh while the Light Brush is active.',
  },
  'src/app/promoteParam.ts · resolveControlHost → exposeParams': {
    count: 1,
    frequency: 'per-action',
    why: 'One promote click; evaluates only for a chain holding a material operator.',
  },
  'src/app/statefulOps.ts · cookSolverStep → evaluate': {
    count: 1,
    frequency: 'deliberate',
    why: 'The injected previous-frame value makes the sub-graph frame-dependent; a shared cache would poison across frames (see its doc comment). One cook steps every kind of state the Solver carries (#1826).',
  },
  'src/app/lightAim.ts · lightAimOps → resolveDrawnParentWorldMatrix': {
    count: 1,
    frequency: 'per-action',
    why: "#1765 — giving a nested light its aim empty: once, to place the empty in the light's group at the point it should face.",
  },
  'src/test-utils/evaluateNodeAlone.ts · evaluateNodeAlone → evaluate': {
    count: 1,
    frequency: 'once',
    why: 'Test helper under src/test-utils; no production caller.',
  },
  'src/viewport/BoxSelectController.tsx · commit → resolveFollowedWorldPosition': {
    count: 1,
    frequency: 'per-action',
    why: 'Box-select commit, once per selectable node.',
  },
  'src/viewport/BoxSelectController.tsx · commit → resolveDrawnWorldTransform': {
    count: 1,
    frequency: 'per-action',
    why: 'Box-select commit, once per selectable node.',
  },
};

/** Every function that takes a cache, as `name@file`. Pinned so the census cannot narrow. */
const TAKERS: string[] = [
  // #353 — constrain's preconditions make ONE cache and hand it to both checks (the target's
  // placement, then the pointee's), each of which resolves the render root.
  'pointeeProblem@src/app/constraintStack.ts',
  'pointeeProblem@src/app/constraintStack.ts',
  'targetProblem@src/agent/mutators/builders/constrain.ts',
  'canApplyTransform@src/app/animate/dispatchApplyTransform.ts',
  // #1353 — a bind reads the mesh and the armature as they evaluate; the panel hands these its
  // shared cache, and the agent verb starts with none (its origin row below).
  'captureStatusOf@src/app/animate/bindSkin.ts',
  'planBindSkin@src/app/animate/bindSkin.ts',
  'valueOf@src/app/animate/bindSkin.ts',
  'canModifyGeometry@src/app/modifierGeometry.ts',
  'canWearMaterial@src/app/modifierGeometry.ts',
  'clipBakeStates@src/app/asset/bakeGeneratedClip.ts',
  'motionCookOffer@src/app/asset/cookMotionGenerations.ts',
  // #1681 — the path fit: the producer's fit, each retarget's world ratio, each playing Object's
  // world unit. The cook button hands these its cache (it reads the fit on every render).
  'motionPathScaleFit@src/app/asset/fitMotionPathScale.ts',
  'retargetRatios@src/app/asset/fitMotionPathScale.ts',
  'worldUnitsOf@src/app/asset/fitMotionPathScale.ts',
  // #1721 — the NLA pane's generated-run strips; the pane hands it the shared UI cache.
  'generatedRuns@src/nodes/motionGenerateRuns.ts',
  // #1718 — a ComfyUI workflow's made state and what regenerating it runs; the Generated tab
  // hands these the shared UI cache, the regenerate road a fresh one per state it reads.
  'regenerateOrder@src/nodes/comfyWorkflowMade.ts',
  'workflowMadeState@src/nodes/comfyWorkflowMade.ts',
  'workflowSourceHash@src/nodes/comfyWorkflowMade.ts',
  // #1717 — the same, over every frame a workflow makes (the hash the app's made states compare);
  // the views hand them the shared UI cache, the regenerate road a fresh one per state it reads.
  'computeWorkflowMadeFrom@src/app/render/workflowMadeFrom.ts',
  'madeStateOf@src/app/render/workflowMadeFrom.ts',
  'passReader@src/app/render/workflowMadeFrom.ts',
  'regenerateOrderOf@src/app/render/workflowMadeFrom.ts',
  'workflowMadeFrom@src/app/render/workflowMadeFrom.ts',
  // #1717 — the shot clips' states; the Video space hands them the shared UI cache.
  'shotClipState@src/app/video/shotClips.ts',
  'shotsToGenerate@src/app/video/shotClips.ts',
  'resolveMeshUVSpace@src/app/resolveMeshUVSpace.ts',
  // #1556 — the Spreadsheet's read of the selected mesh; the view hands it the shared UI cache.
  'attributeSheetOf@src/app/attributeSheet.ts',
  'geometryOf@src/app/attributeSheet.ts',
  'resolveDataKind@src/app/modifierGeometry.ts',
  'scanForFollow@src/viewport/followScan.ts',
  'collectCompositeInputs@src/app/video/compositeDecode.ts',
  // #1879 step 4 — one effect node's evaluated params, for a layer's own effects and a step
  // between layers; collectCompositeInputs hands it its cache.
  'evaluatedEffectOp@src/app/video/compositeDecode.ts',
  'captureCompositeFrame@src/app/video/compositeDecode.ts',
  'aimTargetWorld@src/app/nodeConstraints.ts',
  'aimPointWorld@src/app/nodeConstraints.ts',
  'evaluatedTrackTo@src/app/nodeConstraints.ts',
  'resolveActiveTrackTo@src/app/nodeConstraints.ts',
  'appendComputedSourceRows@src/timeline/layerChannelRows.ts',
  'applyGhostPoseBand@src/viewport/DiffOverlay.tsx',
  // #1715 — a workflow node's inputs at one frame; the frame runner and the probe each hand it
  // the one cache they hold for the whole run.
  'workflowInputsAt@src/render/dryRun.ts',
  // #1715 — the Nodes view reads a workflow node's output extents; the view hands it its cache.
  'withOwnSockets@src/app/sceneGraph.ts',
  'buildOverrideSlotOp@src/app/objectSlotAuthoring.ts',
  'cameraLocalPose@src/app/resolveWorldTransform.ts',
  // #1763 — the keys I takes on a camera; the I key hands it the shared UI cache.
  'cameraInsertKeys@src/app/animate/keyCamera.ts',
  'cameraFocusTargetDistance@src/app/activeCamera.ts',
  // #1950 — a render pass's camera on screen; the evaluator hands it the cache of the walk asking.
  'filmedCameraAt@src/app/filmedCamera.ts',
  'cameraLocalOrientation@src/app/cameraTrackTo.ts',
  'cameraTrackToAim@src/app/cameraTrackTo.ts',
  'collectReferenceRigs@src/app/animate/referenceRigs.ts',
  'collectSkeletonObjects@src/app/skeletonObjects.ts',
  'computedSourceRows@src/timeline/layerChannelRows.ts',
  'curveSamplerFor@src/app/curveSampleSource.ts',
  // #1732 — the rig index: an armature is read once per graph and posed and placed once per time,
  // each with the cache its caller holds (the per-call `drawnArmature` it replaces did the same).
  'armature@src/app/rigIndex.ts',
  'armatureOf@src/app/rigIndex.ts',
  'armaturePoseAt@src/app/rigIndex.ts',
  'armatureWorldAt@src/app/rigIndex.ts',
  'boneWorldHead@src/app/rigIndex.ts',
  'readArmature@src/app/rigIndex.ts',
  'drawnChannels@src/app/resolveWorldTransform.ts',
  'driverChannelValuesForTarget@src/app/paramDrivers.ts',
  'evaluate@src/core/dag/evaluator.ts',
  // #1716 — what a producer delivers into an input, for the ComfyUI runners that walk frames on
  // their own; and the frame pick both it and the evaluator apply. Both forward the caller's cache.
  'evaluateInputRef@src/core/dag/evaluator.ts',
  'pickedArrival@src/core/dag/evaluator.ts',
  // #1716 — the node view's frame-pick marker forwards the UI cache it is handed.
  'sceneGraphOf@src/app/sceneGraph.ts',
  'withPicks@src/app/sceneGraph.ts',
  'picksOn@src/app/sceneGraph.ts',
  'foldOverlays@src/app/cookState.ts',
  'gltfNodeWorldPosition@src/app/gltfNodeWorld.ts',
  // #1337 — solving a placed bone back through a pose layer stack reads the pose under the layer;
  // the bone gizmo hands it the shared UI cache.
  'layerValueForDrawn@src/app/animate/invertPoseStack.ts',
  // #1474 — the pose arriving under a layer at the playhead: the inversion above reads it, and
  // "pose this bone" seeds from it; both hand it the shared UI cache.
  'poseArriving@src/app/animate/invertPoseStack.ts',
  'makeStatefulDriverChannelValue@src/app/statefulOps.ts',
  // #1558 — a driver with a stateful node further back, and the evaluator's own road to the
  // replay: both are handed the cache their caller holds and pass it on.
  'makeStatefulUpstreamDriverChannelValue@src/app/statefulOps.ts',
  'replayStatefulAt@src/app/statefulOps.ts',
  'nativeBoneWorldPosition@src/app/gltfNodeWorld.ts',
  'nodeRefCandidates@src/app/nodeRefCandidates.ts',
  'objectSlotTable@src/app/objectSlotAuthoring.ts',
  'overlaidAt@src/app/resolveWorldTransform.ts',
  'overlaidPaths@src/app/cookState.ts',
  // #480 — the camera overlay folds the drivers bound to the camera; both callers hand it theirs.
  'overlayCameraChannels@src/app/cameraChannels.ts',
  'readCurveSampleAt@src/app/curveSampleSource.ts',
  'bandLightParentWorld@src/app/resolveWorldTransform.ts',
  'readTerrainSampleAt@src/app/geometrySampleSource.ts',
  'readTransformChannelAt@src/app/transformChannelSource.ts',
  'readTransformPositionAt@src/app/transformChannelSource.ts',
  'replayLag@src/app/statefulOps.ts',
  'replaySolverState@src/app/statefulOps.ts',
  'resolveActiveCameraPoseAt@src/app/activeCamera.ts',
  'resolveActiveRigCenter@src/app/studioLightRig.ts',
  'resolveCameraDofAt@src/app/activeCamera.ts',
  'resolveCameraFrustumPose@src/app/activeCamera.ts',
  'resolveCameraPoseAt@src/app/activeCamera.ts',
  'resolveConstraintPosition@src/app/nodeConstraints.ts',
  'resolveConstraintRotation@src/app/nodeConstraints.ts',
  'resolveEvaluatedMesh@src/app/resolveEvaluatedMesh.ts',
  'resolveEvaluatedParam@src/app/resolveEvaluatedParam.ts',
  // #1894 S1 — the stack row's folded influence read; `StackPanel` follows the playhead, so it
  // hands this the shared UI cache (#1389), the way `useAnimatableField` does, and the forward
  // below keeps the walk off the cold-origin census.
  'layerView@src/app/layerView.ts',
  // #1894 S3 — the mix bar's folded amount read, the same forward as `layerView`'s influence.
  'mixOf@src/app/layerView.ts',
  // #1940 T0a — the per-object layer surface forwards its own optional cache straight to `layerView`
  // for every structural row; forwarding makes it a taker, and the forward keeps it off the
  // cold-origin census (it opens no `resolveEvaluatedParam` walk of its own).
  'objectLayerSurface@src/app/objectLayerSurface.ts',
  // #1940 T0b — the value-lane enumerator forwards the same optional cache to `resolveEvaluatedParam`
  // for each channel/strip/driver row's folded read; forwarding makes it a taker too, and keeps the
  // value read off the cold-origin census (it opens no walk of its own either).
  'valueLaneGroups@src/app/objectLayerSurface.ts',
  'resolveEvaluatedTransform@src/app/resolveEvaluatedTransform.ts',
  'resolveFollowedWorldPosition@src/app/nodeConstraints.ts',
  'resolveOwnTransform@src/app/resolveEvaluatedTransform.ts',
  'resolveParentWorldMatrix@src/app/resolveWorldTransform.ts',
  'resolvePrimitiveTransform@src/app/resolveEvaluatedMesh.ts',
  'resolveRigTarget@src/app/studioLightRig.ts',
  'resolveTrackToTarget@src/app/nodeConstraints.ts',
  'resolveTransformParam@src/app/resolveTransformParam.ts',
  'resolveWorldTransform@src/app/resolveWorldTransform.ts',
  // #1727 — the two bodies the timed public reads above call, with the caller's cache.
  'parentWorldMatrixOf@src/app/resolveWorldTransform.ts',
  'worldTransformOf@src/app/resolveWorldTransform.ts',
  // #1829 — the drawn world read and the two seams it enters the walk by, each forwarding the
  // caller's cache.
  'cameraFollowedPosition@src/app/cameraTrackTo.ts',
  'drawnAncestorLocal@src/app/drawnWorldTransform.ts',
  'resolveDrawnParentWorldMatrix@src/app/drawnWorldTransform.ts',
  'resolveDrawnWorldTransform@src/app/drawnWorldTransform.ts',
  'resolveParentWorldMatrixWith@src/app/resolveWorldTransform.ts',
  'resolveWorldTransformWith@src/app/resolveWorldTransform.ts',
  // #1638 — forwards the caller's cache to the world resolver at each playhead it is asked.
  'worldMatrixAt@src/app/resolveWorldTransform.ts',
  'rigChanges@src/app/animate/invertPoseStack.ts',
  'slotAbsenceOf@src/app/objectSlotAuthoring.ts',
  'solverSlot0@src/app/statefulOps.ts',
  'statefulInputAt@src/app/statefulOps.ts',
  'statefulInputVecAt@src/app/statefulOps.ts',
  'controllerRotationAt@src/app/statefulOps.ts',
  'controllerTransformAt@src/app/statefulOps.ts',
  // #1559 — an enclosing template instance's `in`, read with the replay's own cache.
  'liveInputOf@src/app/statefulOps.ts',
  'underParent@src/app/resolveWorldTransform.ts',
  'walk@src/app/resolveWorldTransform.ts',
  'walkParent@src/app/resolveWorldTransform.ts',
  // #1810 — an object's world output, folded with the cache the evaluator walk was given, and the
  // armature it reads a parent bone off.
  'objectWorldFold@src/app/objectWorld.ts',
  // #1811 — a constraint chain's steps, read with the cache the evaluator walk was given.
  'constraintStepFold@src/app/constraintChain.ts',
  'trackToStep@src/app/constraintChain.ts',
  'followPathStep@src/app/constraintChain.ts',
  // #575 — a compute node's keyed settings, read with the cache the evaluator walk was given.
  'keyedParamsOf@src/app/keyedCook.ts',
  // #1813 — the constraint reads take the chain's end, with the cache the reader was given.
  'chainEnd@src/app/nodeConstraints.ts',
  'aimedRotation@src/app/nodeConstraints.ts',
  'chainDrawCorrection@src/app/nodeConstraints.ts',
  'chainParentWorld@src/app/nodeConstraints.ts',
  // #1794 — the chain's position map, read at gizmo seed with the gizmo's cache.
  'chainPositionLinear@src/app/nodeConstraints.ts',
  // #1785 — a transform driver's channels and the value on its `in`, read with the fold's cache.
  'transformDriverChannels@src/app/paramDrivers.ts',
  'inSampler@src/app/paramDrivers.ts',
  'statefulOutputSampler@src/app/statefulOps.ts',
  'boneOf@src/app/objectWorld.ts',
  // #1729 — the walk up and the one path down it, and the search kept for a node held twice; each
  // is handed the cache its public read was given.
  'composeDown@src/app/resolveWorldTransform.ts',
  'sceneChildWorld@src/app/resolveWorldTransform.ts',
  'searchFromRoot@src/app/resolveWorldTransform.ts',
  'wrapperParentWorld@src/app/resolveWorldTransform.ts',
  'topLevelValue@src/app/resolveWorldTransform.ts',
  'dataLaneOverlaySources@src/app/dataLaneOverlay.ts',
  'exposeParams@src/app/exposeParams.ts',
  'mapPresenceBelow@src/app/resolveMaterialFieldOwner.ts',
  'maskedFieldsOf@src/app/resolveMaterialFieldOwner.ts',
  'resolveMaterialFieldOwners@src/app/resolveMaterialFieldOwner.ts',
  'withMaterialMasking@src/app/exposeParams.ts',
];

// ── Controls: a file the census reads alongside `src/`, one call per classification ──────

const CONTROL_FILE = join(__dirname, '__cacheCensusControl__.ts');
const CONTROL = `
import { createEvaluatorCache, evaluate, type EvaluatorCache } from './evaluator';
import type { DagState } from './state';
import { resolveWorldTransform } from '../../app/resolveWorldTransform';

const held = createEvaluatorCache();
const ctx = { time: { frame: 0, seconds: 0, normalized: 0 } };

export function ctlNone(s: DagState) { return evaluate(s, 'x'); }
export function ctlNoneBag(s: DagState) { return evaluate(s, 'x', { ctx }); }
export function ctlNonePositional(s: DagState) { return resolveWorldTransform(s, 'x', ctx); }
export function ctlFresh(s: DagState) { return evaluate(s, 'x', { cache: createEvaluatorCache() }); }
export function ctlPass(s: DagState) { return evaluate(s, 'x', { cache: held }); }
export function ctlPassPositional(s: DagState) { return resolveWorldTransform(s, 'x', ctx, held); }
export function ctlForward(s: DagState, cache?: EvaluatorCache) { return evaluate(s, 'x', { cache }); }
export function ctlOrphan(s: DagState, keep: boolean) {
  const cache = keep ? held : undefined;
  return resolveWorldTransform(s, 'x', ctx, cache);
}
export function ctlOrphanInTaker(s: DagState, cache?: EvaluatorCache) {
  const own = cache && Math.random() > 0.5 ? held : undefined;
  return resolveWorldTransform(s, 'x', ctx, own);
}
export function ctlForwardThroughBag(s: DagState, opts: { cache?: EvaluatorCache }) {
  const at = { ...opts, ctx };
  return evaluate(s, 'x', at);
}
`;

const CONTROL_REL = 'src/core/dag/__cacheCensusControl__.ts';

describe('#1386 — production walks that start with no cache held', () => {
  let census: CacheCensus;
  let product: CacheCensus;
  beforeAll(() => {
    census = runCacheCensus({ [CONTROL_FILE]: CONTROL });
    product = {
      takers: census.takers.filter((t) => t.file !== CONTROL_REL),
      calls: census.calls.filter((c) => c.file !== CONTROL_REL),
    };
  }, 120_000);

  it('classifies each control call by what reaches the cache', () => {
    const got = Object.fromEntries(
      census.calls.filter((c) => c.file === CONTROL_REL).map((c) => [c.enclosing, c.arg]),
    );
    expect(got).toEqual({
      ctlNone: 'none',
      ctlNoneBag: 'none',
      ctlNonePositional: 'none',
      ctlFresh: 'fresh',
      ctlPass: 'pass',
      ctlPassPositional: 'pass',
      ctlForward: 'forward',
      ctlOrphan: 'orphan',
      // #1390 — inside a function that takes a cache, a maybe-undefined local it made itself
      // is still an origin; its own options object handed on is not.
      ctlOrphanInTaker: 'orphan',
      ctlForwardThroughBag: 'forward',
    });
    // A function that forwards its own optional cache becomes a taker itself.
    expect(census.takers.map((t) => `${t.name}@${t.file}`)).toContain(`ctlForward@${CONTROL_REL}`);
  });

  it('reads real calls the way they were fixed or left', () => {
    const at = (file: string, enclosing: string) =>
      product.calls.filter((c) => c.file === file && c.enclosing === enclosing).map((c) => c.arg);
    // #1385 — a still shares one cache across its three walks.
    expect(at('src/app/renderImageAction.ts', 'renderActiveProjectBlob')).toEqual([
      'pass',
      'pass',
      'pass',
    ]);
    // #1318 — each Comfy batch bake hands its one per-bake cache to every frame's read.
    expect(at('src/app/video/compileComfyBatch.ts', 'bakeComfyBatchedTracks')).toEqual(['pass']);
    expect(at('src/app/video/compileComfyBatch.ts', 'bakeBasherControllerValues')).toEqual([
      'pass',
    ]);
  });

  it('sees every function that takes a cache', () => {
    expect(product.takers.map((t) => `${t.name}@${t.file}`).sort()).toEqual([...TAKERS].sort());
  });

  it('lists every origin site, each with its count and a reason', () => {
    const got = Object.fromEntries(originSites(product));
    const want = Object.fromEntries(Object.entries(ORIGINS).map(([k, o]) => [k, o.count]));
    expect(got).toEqual(want);
  });

  it('gives every per-frame or per-edit row an issue', () => {
    const open = Object.entries(ORIGINS)
      .filter(([, o]) => (o.frequency === 'per-frame' || o.frequency === 'per-edit') && !o.issue)
      .map(([k]) => k);
    expect(open).toEqual([]);
  });
});
