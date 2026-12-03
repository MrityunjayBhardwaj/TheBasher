// GENERATED ONCE (P6a) from the pre-P6 `paramToSection` if-chain, then FROZEN.
// Do not regenerate from the subject — see paramHome.gate.test.ts for why.
//
// The ONLY edit this file accepts is a DELETION, when a node type stops existing: #596
// removed the seven fused relics' rows (410 cells → 361) and #599 the last three — BakedMesh
// (5 cells), Curve (6), PerspectiveCamera (11) — taking it to 339. Each dropped GOLDEN_TOTALS
// by the counts those rows recorded. Removing a row cannot launder a routing change, because the
// row being removed is itself the frozen record of what that type routed. Adding or editing
// a row would launder one, which is why the rule is deletion-only.
//
// ── ONE NARROW AMENDMENT, STATED RATHER THAN TAKEN QUIETLY (#638, ns-1b step 6) ───────
//
// The deletion-only rule has no arm for a NEW PARAM ON A SHIPPED NODE, and this phase adds
// two (`SetMaterialOp.faceFrom` / `faceTo`). Something has to give, so it gives in the
// smallest place with the reason written down: a row may be APPENDED TO, never rewritten.
//
// Why that is still safe against the failure the rule exists to prevent. The laundering
// this file guards against is a RE-HOME — an existing param quietly changing which section
// owns it. Every row is compared as ONE STRING, cell for cell, so an existing cell that
// changed value shows up as a changed cell in the diff whether or not anything was
// appended. What an append adds is a cell that had no previous value to launder. The rule
// is therefore: existing cells are frozen; new cells may join, in the same commit as the
// param they record, and never with an edit to a cell already there.
//
// USED AGAIN (#1287): `Scene` appends `frameEnd=(unrouted)` — the scene's End is edited from the
// Timebar (Blender's Timeline header), not an inspector section. `unrouted` 248 → 249, `routed`
// untouched.
//
// USED AGAIN (#1688): `Object` and `Group` each append `clock=transform` — the clock a rig and what
// hangs from it run on, drawn by the transform section's Clock control in the same commit.
// `routed` 150 → 152, `unrouted` untouched.
//
// USED AGAIN (#1594): `Scene` appends `timeSpeed=(unrouted)` — the scene's speed is edited from the
// Timebar beside End, not an inspector section. `unrouted` 257 → 258, `routed` untouched.
//
// USED AGAIN (#1503): `Object`, `Group` and `Collection` each append `viewport=(unrouted)
// render=(unrouted)` — visibility moved off `meta.hidden` into two params, and no inspector card
// draws them yet (the outliner's eye writes `viewport`). `unrouted` 250 → 256, `routed` untouched.
//
// USED AGAIN (#1210): `Object` appends `parentBone=(unrouted)` — the bone an Object is parented
// to is written by the importer before any panel draws it (Blender shows it under Relations).
// `unrouted` 236 → 237, `routed` untouched.
//
// USED AGAIN (#1153): `Object` and `Group` each append `rotationMode=(unrouted)
// quaternion=(unrouted)` — the rotation mode lands before the inspector draws it, so the
// honest cell is `(unrouted)` (the #645 P6 precedent below). `unrouted` 235 → 239, `routed`
// untouched; the inspector commit routes all four under the fourth arm.
//
// FOURTH ARM USED (#1153): those four cells are ROUTED to `transform` in the commit that adds
// the rotation-mode control drawing them (inspectorSectionBody.ts), with each param's `home`.
// `routed` 139 → 143 and `unrouted` 239 → 235 — one in each direction per cell.
//
// USED THREE TIMES (#607, ns-2 steps 12, 13a and 13b), and every use is recorded here
// because an amendment nobody tracks is a rule that quietly became the norm.
// `SetMaterialOp.scope`, `ArrayModifier.scope` and `MirrorModifier.scope` each appended ONE
// cell to the end of a row whose existing cells are byte-identical to what they were — for
// Mirror that is `axis=(unrouted) offset=modifier muted=modifier`, untouched. The append is
// the record of a param that HAS a home; a cell that already carried a value is never
// rewritten, so a re-home cannot be laundered as an addition. `GOLDEN_TOTALS.routed`
// moved by exactly the number of appended cells that route to a section, which is the
// derived half of the same claim — a re-home leaves it unchanged and reds the row instead.
//
// ── THE THIRD ARM, STATED THE SAME WAY (#607, ns-2 step 14) ──────────────────────────
//
// The rule had an arm for dropping a whole ROW and an arm for APPENDING a cell, and none for
// REMOVING a cell from a row that survives. Step 14 retires `SetMaterialOp.faceFrom`/`faceTo`
// — the accommodation the component scope supersedes — so the arm is written rather than
// taken quietly: a cell may be REMOVED in the same commit that removes the param it records,
// and `GOLDEN_TOTALS` moves by exactly what that cell contributed (two `(unrouted)` cells
// here, so `unrouted` 218 → 216 and `routed` is untouched).
//
// 🔴 WHY REMOVAL CANNOT LAUNDER ANYTHING, WHICH IS A DIFFERENT ARGUMENT FROM THE APPEND ONE.
// This golden is compared against the LIVE derivation, cell for cell, as one string. Deleting
// a cell whose param still exists does not hide it — the live row still has that cell and the
// comparison reds. So the deletion direction is checked by the subject itself, and the freeze
// is doing its work in the direction where laundering actually lives: an existing cell
// silently changing VALUE. Removing `faceFrom=(unrouted)` while re-homing `muted` would show
// as both a shorter row and a changed cell, in one diff, in one string.
//
// ── THE FOURTH ARM: AN UNROUTED CELL MAY BE ROUTED (#645 P6) ─────────────────────────
//
// The rule had arms for dropping a ROW, APPENDING a cell, and REMOVING a cell. It had none
// for a cell that reads `(unrouted)` becoming a routed one, and #645 needs exactly that:
// `Object.slotOverrides` was appended as `(unrouted)` when the param landed, because nothing
// rendered it yet and a `home` names the section that RENDERS a param. This phase adds that
// section, so the cell has to move.
//
// 🔴 WHY THIS IS NOT THE LAUNDERING THE FREEZE EXISTS TO CATCH, which is a DIFFERENT
// argument from the other three arms and has to be, because this one really does rewrite a
// cell that already carried a value.
//
// What the freeze guards against is a RE-HOME: a param quietly changing which section owns
// it, section A to section B, where both readings look equally plausible to a reviewer and
// only the frozen cell records which one shipped. `(unrouted)` is not a section. There is no
// prior owner to move away from and no earlier decision being overwritten — the cell records
// that the param had NO home, and the edit records that it now has one. A reviewer reading
// the diff sees a param acquiring a card, not a param changing cards.
//
// And it is checked twice over rather than argued once. `GOLDEN_TOTALS` moves by exactly one
// in each direction — `routed` 126 → 127 and `unrouted` 218 → 217 — so a routing change
// dressed as this one would have to leave both totals intact, which a genuine re-home does
// (it moves a cell between two sections and touches neither total). The totals are what tell
// the two apart, and they are derived from the live subject rather than written here.
//
// THE ARM, STATED: a cell reading `(unrouted)` may be ROUTED, in the same commit that adds
// the param's `home` entry and the section that draws it, and `GOLDEN_TOTALS` must move by
// exactly one in each direction. A cell that already names a section is still frozen.
//
// ── THE FIFTH ARM: A NEW NODE TYPE ADDS A ROW (#668) ─────────────────────────────────
//
// The four arms above all act on a row for a type that already exists. None covers a type
// that did not exist at all, and #668 adds one (`MaskModifier`). The gate forces the issue
// rather than leaving it optional: it asserts `listNodeTypes()` set-equals this table's
// keys, so a new registered type with no row here is a red, and there is no way to ship one
// without taking this decision.
//
// 🔴 WHY A NEW ROW CANNOT LAUNDER ANYTHING, which is the append arm's argument and not the
// re-home one. Laundering is an EXISTING cell silently changing which section owns it. A new
// row has no existing cells — every cell in it is a first value, recording where a param
// that never had a home now lives. There is no prior decision to overwrite, so a reviewer
// reading the diff sees a type arriving with its routing declared, not a type's routing
// changing. `GOLDEN_TOTALS.types` moves by exactly one, and `routed`/`unrouted` move by that
// row's own cells — three routed here, none unrouted — so a re-home smuggled into the same
// commit still shows as a changed cell in a row that already existed.
//
// THE ARM, STATED: a whole ROW may be ADDED, in the same commit that registers the node type
// it records, and `GOLDEN_TOTALS.types` moves by exactly one while `routed`/`unrouted` move
// by exactly the cells the new row contributes. Rows for types that already exist are
// untouched by this arm.
export const GOLDEN_PARAM_HOMES: Readonly<Record<string, string>> = {
  Action: '[layout] name=layout channels=(unrouted)',
  AmbientLight: '[driver] intensity=(unrouted) color=(unrouted)',
  // APPENDED at #907 — `active` says which clip a rebind stood up. Unrouted like
  // its neighbours on this node: no inspector card draws it yet.
  AnimationClip:
    '[animate] name=(unrouted) duration=(unrouted) loop=(unrouted) active=(unrouted) interpolation=(unrouted) poses=(unrouted) sourceHash=(unrouted)',
  // #393 — one cell, and it routes: the armature is an INPUT (the Object it points at), not a
  // param, so the only thing to author on the card is the stack mute.
  ArmatureModifier: '[modifier] muted=modifier',
  ArrayModifier: '[modifier] count=modifier offset=modifier muted=modifier scope=modifier',
  BakedData: '[material] geometry=(unrouted) material=material',
  // ADDED at #1049 — a stored polygon mesh. Placed beside its sibling data kind rather than in
  // strict order; the gate compares sorted keys. `mesh` is unrouted for the reason `GltfData`'s
  // address is: nothing edits a stored mesh's elements yet, so a home would be an empty card.
  // #1052 appends `materialSlots`, unrouted for the reason `GltfData`'s is: the material section
  // edits it through the slot selector, which reads the param directly rather than by a home.
  PolyMeshData: '[material] mesh=(unrouted) material=material materialSlots=(unrouted)',
  BeautyPass: '[render] width=(unrouted) height=(unrouted)',
  BodyInput: '[] input=(unrouted) slot=(unrouted)',
  BodyInputPose: '[] input=(unrouted)',
  BodyInputVec: '[] input=(unrouted) slot=(unrouted)',
  // ADDED at #1826 (the fifth arm) — the rotation and transform twins of BodyInputVec, with
  // its two cells, unrouted as its are.
  BodyInputRotation: '[] input=(unrouted) slot=(unrouted)',
  BodyInputTransform: '[] input=(unrouted) slot=(unrouted)',
  BevelModifier:
    '[modifier] amount=modifier muted=modifier scope=modifier limitMethod=modifier angleLimit=modifier',
  BoneNameMap: '[] name=(unrouted) map=(unrouted)',
  BoxData: '[mesh,material] size=mesh material=material',
  CameraData:
    '[camera] projection=camera fov=camera orthoScale=camera near=camera far=camera sensorSize=camera dofEnabled=camera focusDistance=camera fStop=camera focusOnTarget=camera',
  CameraSelect: '[layout] active=(unrouted)',
  // #1353 — three cells, all on the stack card: the two settings a capture has and the mute. The
  // armature is an INPUT, as it is on `ArmatureModifier`. #1539 adds three more on the same card:
  // the method, and the two settings only the voxel method reads.
  CaptureModifier:
    '[modifier] method=modifier maxInfluences=modifier dropoff=modifier resolution=modifier falloff=modifier muted=modifier',
  Character: '[] name=(unrouted)',
  Clamp: '[] min=(unrouted) max=(unrouted)',
  Collection: '[layout] viewport=(unrouted) render=(unrouted)',
  ClipSelect: '[animate] selectedClipName=(unrouted)',
  ColorCorrect:
    '[effect] brightness=(unrouted) contrast=(unrouted) saturation=(unrouted) muted=(unrouted)',
  ComfyUIWorkflow:
    '[render] graph=(unrouted) imageBindings=(unrouted) frameStart=render frameEnd=render lastGoodFrame=(unrouted) madeFrom=(unrouted) outputPath=render width=(unrouted) height=(unrouted)',
  Composition:
    '[layout] name=layout width=(unrouted) height=(unrouted) fps=(unrouted) durationFrames=(unrouted) background=(unrouted)',
  CurveData: '[curve] points=curve closed=curve resolution=curve',
  CurveRemap: '[] points=(unrouted)',
  DepthPass: '[render] width=(unrouted) height=(unrouted)',
  // APPENDED at #1802 — Fit's Vector mode: the mode and the four per-axis ranges.
  Fit: '[] inMin=(unrouted) inMax=(unrouted) outMin=(unrouted) outMax=(unrouted) clamp=(unrouted) dataType=(unrouted) inMinVector=(unrouted) inMaxVector=(unrouted) outMinVector=(unrouted) outMaxVector=(unrouted)',
  FollowPath:
    '[constraint,driver,stack] name=(unrouted) target=(unrouted) curve=(unrouted) evalTime=(unrouted) offset=(unrouted) mute=(unrouted)',
  GltfAsset:
    '[mesh,driver,material] assetRef=mesh nodeNameMap=(unrouted) childHierarchy=(unrouted) skins=(unrouted) suppressedChildren=(unrouted) keyByGltfNodeIndex=(unrouted)',
  GltfData:
    '[material] assetRef=(unrouted) childName=(unrouted) material=material materialSlots=(unrouted) faceCount=(unrouted) pointCount=(unrouted)',
  GltfSkeleton: '[] skinIndex=(unrouted)',
  Group:
    '[transform,constraint,driver,stack,layout] position=transform rotation=transform scale=transform pivot=transform rotationMode=transform quaternion=transform parentBone=(unrouted) viewport=(unrouted) render=(unrouted) clock=transform',
  IDPass: '[render] width=(unrouted) height=(unrouted)',
  KeyframeChannelColor:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) keyframes=channel',
  KeyframeChannelImage:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) keyframes=channel',
  KeyframeChannelNumber:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) extendBefore=animate extendAfter=animate modifiers=animate keyframes=channel',
  KeyframeChannelQuat:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) keyframes=channel',
  KeyframeChannelText:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) keyframes=channel',
  KeyframeChannelVec2:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) extendBefore=animate extendAfter=animate modifiers=animate axisModifiers=(unrouted) axisExtend=(unrouted) keyframes=channel',
  // APPENDED at #1001 (the second arm) — `sourceClipId` + `sourceHash` recorded
  // which clip a minted channel was seeded from. Nothing writes them since the
  // clone rig's clip-seeded mint retired (#1053); they stay declared for old saves.
  // Machine provenance, so both are unrouted, the same standing as
  // `childName`/`assetRef` beside them: a director never edits them and no card
  // draws them.
  KeyframeChannelVec3:
    '[channel,animate] name=(unrouted) target=(unrouted) paramPath=channel mute=(unrouted) solo=(unrouted) weight=animate blendMode=(unrouted) order=(unrouted) extendBefore=animate extendAfter=animate modifiers=animate axisModifiers=(unrouted) axisExtend=(unrouted) childName=(unrouted) assetRef=(unrouted) sourceClipId=(unrouted) sourceHash=(unrouted) keyframes=channel',
  Lag: '[] factor=(unrouted) seedFrame=(unrouted) sourceTransform=(unrouted)',
  // #1879 — `enabled` became `muted` (the stack mute); routed the same way, nowhere.
  Layer:
    '[layout,animate] name=layout muted=(unrouted) solo=(unrouted) locked=(unrouted) startFrame=animate inPoint=(unrouted) outPoint=(unrouted) blendMode=(unrouted) opacity=(unrouted) transform=(unrouted)',
  LightData:
    '[light] lightKind=light intensity=light color=light distance=light decay=light angle=light penumbra=light width=light height=light tex=light',
  LightProfileSelect: '[layout] selectedProfile=(unrouted)',
  LightRig: '[layout] name=layout center=(unrouted) radius=(unrouted)',
  LocomotionState: '[] speed=(unrouted) loop=(unrouted)',
  MakeVec3: '[]',
  // ADDED at #1784 (the fifth arm) — the Transform vocabulary. Paramless, like MakeVec3.
  CombineTransform: '[]',
  SeparateTransform: '[]',
  PolarSplit: '[]',
  OwnWorld: '[] object=(unrouted)',
  MultiplyTransforms: '[]',
  InvertTransform: '[]',
  TransformPoint: '[]',
  TransformDirection: '[]',
  EulerToRotation: '[]',
  RotationToEuler: '[]',
  ComponentGroupOp: '[modifier] name=modifier muted=modifier scope=modifier',
  MaskModifier: '[modifier] keep=modifier muted=modifier scope=modifier',
  Material: '[material] material=material',
  MaterialOverride:
    '[material] name=(unrouted) color=material roughness=material metalness=material opacity=material emissive=material emissiveIntensity=material overridden=(unrouted) ignoreSourceMaterial=(unrouted) slotIndex=(unrouted)',
  MaterialOverrideOp:
    '[material] name=(unrouted) color=material roughness=material metalness=material opacity=material emissive=material emissiveIntensity=material overridden=(unrouted) muted=(unrouted) scope=(unrouted)',
  Math: '[] op=(unrouted)',
  MediaClip:
    '[layout] name=layout src=(unrouted) mediaKind=(unrouted) srcFps=(unrouted) srcFrames=(unrouted) width=(unrouted) height=(unrouted)',
  MirrorModifier: '[modifier] axis=(unrouted) offset=modifier muted=modifier scope=modifier',
  // APPENDED at #1801 — `dataType` picks which sockets Mix has on; unrouted like `factor`.
  Mix: '[] factor=(unrouted) dataType=(unrouted)',
  // APPENDED at #902 — text-to-motion as a node. Unrouted like its neighbours
  // (AnimationClip, RetargetClip, Scatter) and for their reason: no inspector card
  // draws these yet, and a home would claim a section renders them when none does.
  // #1720 — text/image-to-3D as a node. Unrouted like MotionGenerate's row and for its reason: no
  // inspector card draws them; the Library's Generate form mints them and its details show them.
  ModelGenerate:
    '[] prompt=(unrouted) references=(unrouted) seed=(unrouted) provider=(unrouted) rig=(unrouted) count=(unrouted) negativePrompt=(unrouted) faceLimit=(unrouted) quad=(unrouted) texture=(unrouted) pbr=(unrouted) variants=(unrouted)',
  MotionGenerate:
    // #1124 — `name` retired: the clip owns a generated motion's name.
    '[animate] prompt=(unrouted) seed=(unrouted) model=(unrouted) seconds=(unrouted) pathScale=(unrouted)',
  Navmesh: '[] halfSize=(unrouted) obstacles=(unrouted)',
  Noise:
    '[] scale=(unrouted) phase=(unrouted) octaves=(unrouted) amplitude=(unrouted) offset=(unrouted)',
  NormalPass: '[render] width=(unrouted) height=(unrouted)',
  Null: '[transform,constraint,driver,stack] position=transform rotation=transform scale=transform',
  Object:
    '[transform,layers,constraint,driver,modifier,slots,stack] position=transform rotation=transform scale=transform slotOverrides=slots overridden=(unrouted) rotationMode=transform quaternion=transform parentBone=(unrouted) viewport=(unrouted) render=(unrouted) clock=transform',
  ParamDriver:
    '[driver] target=(unrouted) paramPath=(unrouted) blendMode=(unrouted) order=(unrouted) mute=(unrouted) sourceSpare=(unrouted) sourceTransform=(unrouted) sourceTransformVec=(unrouted)',
  PosedSkeleton: '[] amplitude=(unrouted) frequency=(unrouted)',
  Prompt: '[render] text=(unrouted) negative=(unrouted) tags=(unrouted)',
  RenderJob: '[render] jobId=render frameStart=render frameEnd=render fps=render outputPath=render',
  RenderOutput: '[render] postFx=(unrouted) width=(unrouted) height=(unrouted)',
  // #901 — one param, the output clip's name. Everything else it produces comes
  // from its three inputs, which is the point of the node.
  // #1240 — the pose layer that absorbed PoseOverride (retired, #1243). No `home` declared: the
  // params are the layer itself. Its controls arrive with the writers (#1244).
  // #1343 appends `ik` (an ik layer's chain), unrouted like the rest: its controls arrive with #1510.
  PoseLayer:
    '[animate] name=(unrouted) mode=(unrouted) weight=(unrouted) mute=(unrouted) solo=(unrouted) members=(unrouted) channels=(unrouted) ik=(unrouted)',
  RetargetClip: '[animate] name=(unrouted) active=(unrouted) sampleRate=(unrouted)',
  Rig: '[]',
  SampleGeometry:
    '[] sourceGeometry=(unrouted) at=(unrouted) method=(unrouted) direction=(unrouted) orientation=(unrouted) farthest=(unrouted)',
  Scatter:
    '[mesh,driver,material] density=(unrouted) seed=(unrouted) bounds=(unrouted) scaleJitter=(unrouted) randomYaw=(unrouted)',
  Scene:
    '[environment,layout] envSource=environment envIntensity=environment envRotationY=environment envBackground=environment frameEnd=(unrouted) activeCollection=(unrouted) timeSpeed=(unrouted)',
  // APPENDED at #638 — the face range. Unrouted like `muted`, and for the node's own
  // recorded reason: `SetMaterialOp` declares no inspector section at all, because its
  // reference authors this node in the graph editor and a titled empty card is the shape
  // the reachability gate exists to catch. `muted`'s cell is unchanged.
  // APPENDED AGAIN at ns-2 step 12 — `scope`, the first component-scope param in the app.
  // Unrouted for the identical reason, and appended rather than the row being rewritten:
  // the whole row is compared as ONE string, so an append leaves every existing cell
  // byte-identical and a re-home anywhere in the row still shows as a diff. The three
  // cells before it are untouched.
  SetMaterialOp: '[] muted=(unrouted) scope=(unrouted)',
  Skeleton: '[] bones=(unrouted)',
  Solver: '[] seedFrame=(unrouted) sourceTransform=(unrouted) sourceTransformVec=(unrouted)',
  SphereData:
    '[mesh,material] radius=mesh widthSegments=mesh heightSegments=mesh material=material',
  Strip:
    '[layout] name=layout action=(unrouted) target=(unrouted) start=(unrouted) timeScale=(unrouted) repeat=(unrouted) reverse=(unrouted) extrapolate=(unrouted) blendMode=(unrouted) influence=(unrouted) blendIn=(unrouted) blendOut=(unrouted) muted=(unrouted)',
  TemplateDefinition: '[] definition=(unrouted) keep=(unrouted)',
  TimeSource: '[]',
  Track: '[layout] name=layout strips=(unrouted) order=(unrouted) mute=(unrouted) solo=(unrouted)',
  TrackTo:
    '[constraint,driver,stack] name=(unrouted) target=(unrouted) aimNode=(unrouted) aimBone=(unrouted) aimPoint=(unrouted) aimSpace=(unrouted) up=(unrouted) roll=(unrouted) mute=(unrouted)',
  Transform: '[transform,constraint,driver] position=transform rotation=transform scale=transform',
  TransformClip:
    '[animate] name=(unrouted) duration=(unrouted) loop=(unrouted) keyframes=(unrouted)',
  // #994 — every param routed, and there are only two. A modifier that reshapes nothing still
  // owes the inspector the same card every other modifier draws.
  UVProjectModifier: '[modifier] size=modifier muted=modifier',
  Value: '[] value=(unrouted)',
  Vec3Math: '[] op=(unrouted) scalar=(unrouted)',
  VecBreak3: '[]',
  VideoStitch: '[render] codec=render fps=render outputPath=render',
  WalkPath: '[] from=(unrouted) to=(unrouted) sampleCount=(unrouted)',
};

// 215 → 217 at #638: the two appended `SetMaterialOp` cells, both unrouted. `routed` is
// unchanged, which is the number that would have moved had anything been re-homed.
// 217 → 218 at ns-2 step 12: the appended `SetMaterialOp.scope` cell, unrouted. `routed`
// is STILL 124, and that is the half of this pair which discriminates — an appended param
// only ever moves `unrouted`, so a `routed` that moved would mean a param changed homes
// under cover of an addition, which is precisely what a lone total cannot show.
// 216 → 217 at #682: the appended `MaterialOverrideOp.scope` cell, unrouted, when that
// operator started honouring the selection it had been declaring. `routed` is STILL 126 —
// the same discriminating half, and the reason this is one appended cell rather than a
// rewritten row.
// 80 → 81 types and 127 → 130 routed at #668: `MaskModifier`'s whole row arrives under the
// fifth arm above, and all three of its cells route (`keep`, `muted`, `scope` → modifier).
// `unrouted` is UNCHANGED, which is the derived half of the claim that nothing existing was
// re-homed to make room for it.
// 81 → 82 types and 130 → 132 routed at #818: `BevelModifier`'s whole row arrives under the
// fifth arm above, and BOTH of its cells route (`amount`, `muted` → modifier). `unrouted` is
// UNCHANGED — the derived half of the claim that nothing existing was re-homed to make room.
// It routes two cells and not three because this is the one modifier that declares no scope,
// which is a deferral rather than a fact; its header says why.
// 133 → 135 routed at #847: `BevelModifier` appends `limitMethod` and `angleLimit`, both to
// the modifier section, as the two halves of one authoring control — a method and the value it
// reads. `types` and `unrouted` are UNCHANGED, which is the derived half of the claim that the
// append re-homed nothing: an angle limit is a SECOND producer of the selection this operator
// already had, not a re-routing of the scope it produced before.
// 82 → 83 types and 217 → 218 unrouted at #901: `RetargetClip`'s whole row arrives under
// the fifth arm above, and its ONE cell (`name`) does not route. `routed` is UNCHANGED —
// the derived half of the claim that nothing existing was re-homed to make room for it.
// The row is one cell because the node's output is a function of its three INPUTS; there
// is nothing else about it to author as a param, which is the point of the node.
// #389 — A ROW IS REPLACED, WHICH IS A FOURTH SHAPE AND IT GETS ITS OWN NOTE.
// `GltfChild` (3 routed / 4 unrouted) is DELETED under the deletion-only rule — the split
// retired the kind, and the row being removed is itself the frozen record of what it routed.
// `GltfData` (1 routed / 3 unrouted) is ADDED as a wholly new node type, the fifth arm.
// Doing both in one commit is what makes this look like a rewrite, so the arithmetic is
// spelled out rather than left to be re-derived. The base is main's AFTER the motion
// generator landed (84 / 135 / 226), not the 83 / 135 / 219 this branch was cut against:
//   types    84 - 1 + 1     = 84   (unchanged — one kind out, one in)
//   routed  135 - 3 + 1     = 133  (the fused kind routed its three TRS params to
//                                   'transform'; the data half routes only `material`,
//                                   because the pose it used to route moved to `Object`,
//                                   whose row already had position/rotation/scale)
//   unrouted 226 - 4 + 3 + 1 = 226 (`assetRef`/`childName`/`materialSlots` stay unrouted on
//                                   the data half, as the address and a captured readout
//                                   rather than authored rows; the +1 is `Object` GAINING
//                                   `overridden=(unrouted)`, which left the fused kind with
//                                   the pose. That term is the one an earlier draft of this
//                                   note stated in prose and then left out of the sum — it
//                                   is why the total does not move at all, and the gate is
//                                   what caught the omission rather than the reasoning.)
// The re-home this file exists to catch is therefore VISIBLE in it: the three TRS cells do
// not reappear anywhere, because `Object` already routed position/rotation/scale before
// this change. A re-home would have moved `routed` by a different number than 2.
// 84 -> 87 types, and every arrival is INDEPENDENT — which is the claim this file exists to
// make. Nothing existing was re-homed to make room for any of them, and a re-home would show
// up as one total moving without its own arrival to explain it.
//
//   #974  `PoseOverride`        +1 type,  +5 unrouted, routes none
//   #994  `UVProjectModifier`   +1 type,  +2 routed (`size`, `muted` -> modifier). Two cells
//         rather than three for the same reason `BevelModifier`'s row gave before #847: this
//         modifier declares no scope, and its header says the deferral is a decision.
//   #1001 `KeyframeChannelVec3` +2 unrouted — the append arm's derived half.
//   #1027 `ComponentGroupOp`    +1 type,  +3 routed (`name`, `muted`, scope -> modifier).
//   #1023 `GltfData.faceCount`  +1 unrouted, and UNROUTED DELIBERATELY, on exactly the
//         argument this file's GltfData row already makes for `assetRef`, `childName` and
//         `materialSlots`. A home names the section that RENDERS a param, and there is
//         nothing to render: a face count is not authored, cannot be edited, and has no
//         control. Routing it "for completeness" is the #458 defect this golden exists to
//         catch — a titled, permanently empty cell, declared so a field would not look
//         absent and then believed by machinery that reads declarations, not the comments
//         beside them.
//
// 🔴 THE MERGE ARITHMETIC, STATED BECAUSE THE CONFLICT WAS A COUNTER ON BOTH SIDES. This
// file conflicted when the AI stack merged `origin/main`: both sides had appended rows and
// bumped these totals, so NEITHER side's numbers were correct and taking either wholesale
// would have laundered the other's rows — the exact failure the deletion-only rule guards.
// #994 is the one arrival BOTH sides already carried, so the resolution is base plus each
// side's unique arrivals, counted once:
//   types    84 +1(#974) +1(#994) +1(#1027)                  = 87
//   routed  133 +2(#994) +3(#1027)                           = 138
//   unrouted 226 +5(#974) +2(#1001) +1(#1023) +1(#1040)      = 235
//
// #1040 adds `gltf.pointCount` UNROUTED, which is the correct home for it and not an omission:
// a home names what RENDERS, and nothing renders a point count — it is an element fact for the
// model's own questions. Its reader is named in `paramReach.ts` (`pointCountOf`), which is the
// table that asks "who reads this"; this one asks "where does it show", and the honest answer
// is nowhere. Same shape as `faceCount` one arrival earlier.
//
// #1049 adds `PolyMeshData` as a wholly new node type: +1 type, +1 routed (`material`), +1
// unrouted (`mesh`, see its row). Nothing existing moved:
//   types 87 + 1 = 88 · routed 138 + 1 = 139 · unrouted 235 + 1 = 236
//
// #1052 appends `PolyMeshData.materialSlots`, unrouted (see its row): +1 unrouted.
//   types 88 · routed 139 · unrouted 235 + 1 = 236
//
// #1153 routes four rows under the transform section's rotation arm (see their rows): +4 routed.
//   types 88 · routed 139 + 4 = 143 · unrouted 236
//
// #393 adds `ArmatureModifier` as a wholly new node type: +1 type, +1 routed (`muted`). Nothing
// existing moved:
//   types 88 + 1 = 89 · routed 143 + 1 = 144 · unrouted 236
//
// #1240 adds `PoseLayer` as a wholly new node type: +1 type, +6 unrouted (see its row). Counted
// from the constant as committed (237 — one more than the trail above ends on; that gap predates
// this arrival and is not resolved here):
//   types 89 + 1 = 90 · routed 144 · unrouted 237 + 6 = 243
//
// #1241 appends `PoseLayer.solo`, unrouted (see its row): +1 unrouted.
//   types 90 · routed 144 · unrouted 243 + 1 = 244
//
// #1225 appends `RetargetClip.sampleRate`, unrouted, beside its other two: +1 unrouted.
//   types 90 · routed 144 · unrouted 244 + 1 = 245
//
// #1225 adds `AnimationClip.interpolation` (Linear / Constant), unrouted beside its keys: +1 unrouted.
//   types 90 · routed 144 · unrouted 245 + 1 = 246
//
// Merged with main (#1284 and its sibling on the AI track): +2 unrouted — `TrackTo.aimBone`, homed
// like its sibling `aimNode`, and the other arrival counted by main's golden (236 → 238).
//   types 90 · routed 144 · unrouted 246 + 2 = 248
//
// #1447 appends `Group.parentBone`, unrouted as `Object.parentBone` is (#1210): an imported Empty
// hung from a bone. +1 unrouted.
//   types 90 · routed 144 · unrouted 248 + 1 = 249
//
// #1243 retires `PoseOverride`, its five params all unrouted: −1 type, −5 unrouted.
//   types 89 · routed 144 · unrouted 249 − 5 = 244
//
// #1343 appends `PoseLayer.ik`, unrouted (see its row): +1 unrouted.
//   types 89 · routed 144 · unrouted 244 + 1 = 245
//
// Merged with main (#1520, collections and visibility): main's side is types 91 · unrouted 256;
// on top of it this branch adds `Scene.frameEnd` (+1), retires `PoseOverride` (−1 type, −5) and
// appends `PoseLayer.ik` (+1).
//   types 91 − 1 = 90 · routed 144 · unrouted 256 + 1 − 5 + 1 = 253
//
// #1548 retires the Solver's four input leaves (`PrevFrame`, `SolverInput`, `PrevFrameVec`,
// `SolverInputVec`) for `BodyInput` and `BodyInputVec`, each with `input` and `slot` unrouted:
// −4 + 2 types; unrouted −1 (`PrevFrameVec.slot`) + 4.
//   types 90 − 4 + 2 = 88 · routed 144 · unrouted 253 − 1 + 4 = 256
//
// #1357 adds `Rig` (no params) and its pose leaf `BodyInputPose` (`input`, unrouted):
//   types 88 + 2 = 90 · routed 144 · unrouted 256 + 1 = 257
//
// #1353 adds `CaptureModifier` as a wholly new node type: +1 type, +3 routed (`maxInfluences`,
// `dropoff`, `muted`). Nothing existing moved:
//   types 90 + 1 = 91 · routed 144 + 3 = 147 · unrouted 257
//
// #1539 appends three cells to `CaptureModifier` (`method`, `resolution`, `falloff`), all routed
// to its own card. No type added, nothing existing moved:
//   types 91 · routed 147 + 3 = 150 · unrouted 257
//
// #1557 adds `TemplateDefinition`, a template held in the graph, with `definition` and `keep`
// unrouted (no inspector card shows a definition yet). #1594 appends `Scene.timeSpeed`, unrouted
// as `Scene.frameEnd` is (both live in the Timebar). Nothing existing moved:
//   types 91 + 1 = 92 · routed 150 · unrouted 257 + 2 + 1 = 260
// #1688 appends `Object.clock` and `Group.clock`, each routed to `transform`, where the Clock
// control draws it, in the commit that adds the param (the append rule above). +2 routed.
//   types 92 · routed 150 + 2 = 152 · unrouted 260
// #1666 retires `Shot` (`name` routed to layout; `startTime`, `endTime` unrouted) and `Cut`
// (`transitionFrame` unrouted), and their rows with them:
//   types 92 - 2 = 90 · routed 152 - 1 = 151 · unrouted 260 - 3 = 257
// #1759 adds `TrackTo.aimSpace` and `TrackTo.roll`, unrouted like every other Track-To param
// (the constraint card draws the node's own rows). Nothing existing moved:
//   types 90 · routed 151 · unrouted 257 + 2 = 259
// #1764 retires `CameraData.lookAt` and `CameraData.roll`, both routed to `camera`: a camera is
// turned by its Object's rotation or a Track-To (#487), and the lens holds no aim. Removed, not
// moved, so the `camera` row loses its two cells:
//   types 90 · routed 151 - 2 = 149 · unrouted 259
// #1765 retires `LightData.target` and `LightData.lookAt`, both routed to `light`: a light is
// turned by its Object's rotation or a Track-To, and its data holds no aim. Removed, not moved,
// so the `light` row loses its two cells:
//   types 90 · routed 149 - 2 = 147 · unrouted 259
// #1784 adds eight paramless node types (the Transform vocabulary): Combine/Separate Transform,
// Multiply/Invert Transform(s), Transform Point/Direction, Euler to Rotation, Rotation to Euler.
// No cells, so only the type count moves:
//   types 90 + 8 = 98 · routed 147 · unrouted 259
// #1801 appends `Mix.dataType`, unrouted like `factor` (the generic param list draws it):
//   types 98 · routed 147 · unrouted 259 + 1 = 260
// #1802 appends Fit's `dataType` and its four per-axis ranges, unrouted like its neighbours:
//   types 98 · routed 147 · unrouted 260 + 5 = 265
// #1826 adds BodyInputRotation and BodyInputTransform, two cells each (`input`, `slot`),
// unrouted like BodyInputVec's:
//   types 98 + 2 = 100 · routed 147 · unrouted 265 + 4 = 269
// #1720 adds `ModelGenerate`, its twelve params unrouted (the Library's Generate form mints them):
//   types 103 + 1 = 104 · routed 147 · unrouted 271 + 12 = 283
// #1715 removes ComfyUIWorkflow's `presetId` (routed to render): the node runs its workflow file.
//   types 104 · routed 147 - 1 = 146 · unrouted 283
// #1718 adds ComfyUIWorkflow's `madeFrom`, unrouted like `lastGoodFrame` (the run road writes it):
//   types 104 · routed 146 · unrouted 283 + 1 = 284
// #1811 retires the constraint `order` on TrackTo and FollowPath, both unrouted (the wires are the
// order now):
//   types 104 · routed 146 · unrouted 284 − 2 = 282
export const GOLDEN_TOTALS = { types: 104, routed: 146, unrouted: 282 } as const;
