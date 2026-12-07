// Mutator barrel — register all first-party mutators.
//
// REF: P2.5.2 PLAN §5 Wave C.

export {
  registerMutator,
  getMutator,
  getMutatorMetadata,
  listMutators,
  listMutatorSummaries,
  firstSentence,
  __resetMutatorRegistryForTests,
} from './catalog';
export type { MutatorMetadata, MutatorSummary } from './catalog';
export type {
  MutatorDefinition,
  MutatorContract,
  MutatorPlan,
  MutatorRejection,
  MutatorValidationResult,
  PreservedAspect,
  LossyAspect,
  PreconditionResult,
} from './types';
export { validatePlan } from './validate';

import { registerMutator } from './catalog';
import { setObjectSlotMaterialMutator } from './builders/setObjectSlotMaterial';
import { rotateMutator } from './builders/rotate';
import { translateMutator } from './builders/translate';
import { scaleMutator } from './builders/scale';
import { setMaterialColorMutator } from './builders/setMaterialColor';
import { duplicateMutator } from './builders/duplicate';
import { deleteNodeMutator } from './builders/deleteNode';
import { addChannelMutator } from './builders/addChannel';
import { keyframeMutator } from './builders/keyframe';
import { simplifyChannelMutator } from './builders/simplifyChannel';
import { removeKeyframesMutator } from './builders/removeKeyframes';
import { cameraTrajectoryMutator } from './builders/cameraTrajectory';
import { shotCreateMutator } from './builders/shotCreate';
import { retargetMutator } from './builders/retarget';
import { addPassMutator } from './builders/addPass';
import { addAIPassMutator } from './builders/addAIPass';
import { addStitchMutator } from './builders/addStitch';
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
import { setComponentScopeMutator } from './builders/setComponentScope';
import { poseBoneMutator } from './builders/poseBone';
import { setPoseMemberModeMutator } from './builders/setPoseMemberMode';
import { setPoseLayerStateMutator } from './builders/setPoseLayerState';
import { editPoseLayerStackMutator } from './builders/editPoseLayerStack';
import { renameBoneMutator } from './builders/renameBone';
import { editSkeletonMutator } from './builders/editSkeleton';
import { addIkMutator } from './builders/addIk';
import { bindSkinMutator } from './builders/bindSkin';
import { bakePoseMutator } from './builders/bakePose';
import { wrapInRigMutator } from './builders/wrapInRig';
import { constrainMutator, unconstrainMutator } from './builders/constrain';
import { setHiddenMutator } from './builders/setHidden';
import { setOutputMutator } from './builders/setOutput';
import { addTemplateInstanceMutator, collapseToTemplateMutator } from './builders/templates';

export {
  rotateMutator,
  translateMutator,
  scaleMutator,
  setMaterialColorMutator,
  duplicateMutator,
  deleteNodeMutator,
  addChannelMutator,
  keyframeMutator,
  simplifyChannelMutator,
  removeKeyframesMutator,
  shotCreateMutator,
  cameraTrajectoryMutator,
  retargetMutator,
  addPassMutator,
  addAIPassMutator,
  addStitchMutator,
  randomizeMutator,
  addModifierMutator,
  addChannelModifierMutator,
  setChannelExtendMutator,
  setKeyframeInterpMutator,
  createActionMutator,
  addStripMutator,
  setStripTimingMutator,
  setStripBlendMutator,
  setTrackStateMutator,
  setObjectSlotMaterialMutator,
  setComponentScopeMutator,
  poseBoneMutator,
  setPoseMemberModeMutator,
  setPoseLayerStateMutator,
  editPoseLayerStackMutator,
  renameBoneMutator,
  editSkeletonMutator,
  addIkMutator,
  bindSkinMutator,
  bakePoseMutator,
  wrapInRigMutator,
  collapseToTemplateMutator,
  addTemplateInstanceMutator,
  constrainMutator,
  unconstrainMutator,
  setHiddenMutator,
  setOutputMutator,
};

export function registerAllMutators(): void {
  registerMutator(rotateMutator);
  registerMutator(translateMutator);
  registerMutator(scaleMutator);
  registerMutator(setMaterialColorMutator);
  // #645 P4 — the OBJECT-side half of the same question. `setMaterialColor` writes the
  // material every reader of that data shares; this one re-points a single slot for ONE
  // object and leaves the shared data untouched.
  registerMutator(setObjectSlotMaterialMutator);
  registerMutator(duplicateMutator);
  registerMutator(deleteNodeMutator);
  // #1445 — the outliner eye's verb: #334 took setHidden off dag.exec, and this replaces it.
  registerMutator(setHiddenMutator);
  // #1550 — the display and render flags: which node the app draws and renders.
  registerMutator(setOutputMutator);
  // P3 Wave B — animation Mutators (THESIS §42, issue #34). v0.7 #199: the
  // AnimationLayer wrapper is retired (direct channels, V57). `addLayer` is gone;
  // `addChannel` now mints a FREE-FLOATING channel (no layer), then `keyframe`
  // appends samples to it by channelId.
  registerMutator(addChannelMutator);
  registerMutator(keyframeMutator);
  // P6 W6 — RDP simplify; issue #60 / H36 — removeKeyframes parameterizes
  // the former clearChannel ('all') and deleteKeyframe ({time}) into one
  // op (Blender Shift-Alt-I + Alt-I share an underlying handler).
  registerMutator(simplifyChannelMutator);
  registerMutator(removeKeyframesMutator);
  registerMutator(shotCreateMutator);
  // A3 (#774) — a named shot becomes a wired, aimed camera path. A mutator rather
  // than a capability: a trajectory is about five Vec3s, which is what a language
  // model emits well, so no service, stub or transport is involved.
  registerMutator(cameraTrajectoryMutator);
  // #353 — the constraint family's verbs: aim at / ride along, and remove. Their kind
  // axis is ADDABLE_CONSTRAINTS itself, so a new constraint kind needs no mutator work.
  registerMutator(constrainMutator);
  registerMutator(unconstrainMutator);
  // P3.1 Wave C — animation retargeting
  registerMutator(retargetMutator);
  // P4 Wave C — render graph
  registerMutator(addPassMutator);
  // P5 Wave C — AI render bridge
  registerMutator(addAIPassMutator);
  // P5 Wave D — video stitch
  registerMutator(addStitchMutator);
  // P7.2 — issue #26 path B: per-target randomization, N × P ops in
  // one atomic dispatch.
  registerMutator(randomizeMutator);
  // #209 (epic #201) — the geometry OperatorStack's agent op: add a SOP/modifier
  // (ArrayModifier) on top of a mesh's stack, through the same operatorStack
  // wiring the UI uses (V58, §2.2 "add a Subdivide / add a Track-To").
  registerMutator(addModifierMutator);
  // #281 (Blender anim-parity) — agent authoring op for the channel F-Modifier
  // stack (#274–#280): add a Noise/Cycles/Generator/Limits/Stepped/Envelope
  // modifier via the same defaultModifier() factory the NPanel "+ Add" uses (V88 D2).
  registerMutator(addChannelModifierMutator);
  // #281 — agent authoring op for per-side channel extrapolation (hold/slope,
  // #269/#275, V88 D1): the agent counterpart of the NPanel Extend dropdowns.
  registerMutator(setChannelExtendMutator);
  // #281 — agent authoring op for per-keyframe interpolation / ease / handle type
  // (#272/#273): the agent counterpart of the curve editor's interp/handle pickers.
  registerMutator(setKeyframeInterpMutator);
  // #283 Phase 4 (NLA agent mutators) — author + place the Action/Strip/Track
  // vocabulary. createAction mints an immutable relative-path Action (addNode);
  // addStrip binds it to a target and lands it in a Track (auto-creating the Track
  // when trackId is omitted, appending via setParam(Track,'strips')). Track-birth
  // folds into addStrip → no colliding standalone createTrack (V14/V88 D2).
  registerMutator(createActionMutator);
  registerMutator(addStripMutator);
  // #283 Phase 4 inc 4B — edit a placed Strip: retime (start/timeScale/repeat/reverse)
  // and blend (blendMode/influence/blendIn/blendOut, the Phase-3 crossfade seam). Two
  // setParam mutators separated by honest lossy kinds (timing vs blend) under ['Strip'].
  registerMutator(setStripTimingMutator);
  registerMutator(setStripBlendMutator);
  // #283 Phase 4 inc 4C — Track state: order (cross-track fold rank, I-2) / mute / solo.
  // requiredNodeTypes:['Track'] is the honest V14 discriminator vs the set-Strip family.
  registerMutator(setTrackStateMutator);

  // #667 — the agent's road to a component scope. Eligibility is derived from the
  // registry (does the target declare a `scope` param?), so requiredNodeTypes is empty
  // and a seventh scoped operator needs no edit here.
  registerMutator(setComponentScopeMutator);

  // #993 — the pose lane's AUTHOR. `PoseOverride` was registered, evaluated and
  // consumed by the render band while nothing in the codebase could bring one into
  // existence; a lane is not shipped until something can author it. It now authors
  // into a native character's pose layer (#1244); `PoseOverride` itself retired (#1243).
  registerMutator(poseBoneMutator);
  // #1242 — a pose layer member's rotation mode, converted or resampled.
  registerMutator(setPoseMemberModeMutator);
  // #1927 — a pose LAYER's weight / mute / solo (the stack row's layer state).
  // requiredNodeTypes:['PoseLayer'] is the honest V14 discriminator vs setPoseMemberMode / setTrackState.
  registerMutator(setPoseLayerStateMutator);
  // #1927 — add / delete / move a pose layer in a character's stack: the Anim Layers tab's own plans.
  registerMutator(editPoseLayerStackMutator);
  // #1201 — rename a bone, and every record that names it.
  registerMutator(renameBoneMutator);
  registerMutator(editSkeletonMutator);
  // #1510 — Add › IK on a tip joint: goal and pole bones and an ik layer, in one step.
  registerMutator(addIkMutator);
  // #1353 — bind a mesh to an armature: Capture and the Armature modifier, both connected.
  registerMutator(bindSkinMutator);
  // #1215 — bake computed motion into keys on a pose layer.
  registerMutator(bakePoseMutator);
  // #1357 — the layers over a character's motion, moved inside one Rig node.
  registerMutator(wrapInRigMutator);
  // #1557 — a project's templates: collapse nodes into one, and add more instances of it.
  registerMutator(collapseToTemplateMutator);
  registerMutator(addTemplateInstanceMutator);
}
