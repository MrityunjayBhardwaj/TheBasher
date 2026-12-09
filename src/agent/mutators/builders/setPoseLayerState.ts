// setPoseLayerState Mutator — set a pose layer's weight / mute / solo / mode / name (#1927, the
// layer half of the stack's pose row). The agent counterpart of the layer footer's controls and the
// Anim Layers tab's settings rows: `weight` (the layer's blend strength over the pose that arrives,
// 0..1), `mute` (bypass the whole layer), `solo` (play this layer alone — every non-solo layer is
// silent while one is soloed), `mode` (override / additive / ik — the stored value; the UI labels
// `additive` "combine", Blender's word, via PoseLayer's `optionLabels`) and `name`. Provide ≥1 field.
// Each is a plain param on the layer, written by the same `setParam` the tab's param rows write, so
// mode and name join this verb rather than a parallel one: one verb per layer's own settings, as the
// tab lists them (name, mode, weight, solo, mute). Adding, deleting and moving a layer is the stack's
// edit, not the layer's: `mutator.pose.editPoseLayerStack`.
//
// read == render: layerView shows the FOLDED weight the pose fold uses (poseLayerWeightOf), so a
// set here moves the row and the drawn pose together. The member curves are untouched — this sets
// the layer-level blend state, not a key.
//
// Distinct from setPoseMemberMode (a MEMBER's rotation mode) and setTrackState (an NLA Track) by
// requiredNodeTypes:['PoseLayer'] — the honest V14 signature discriminator. Mirrors setTrackState:
// one setParam per provided field on a distinct paramPath, targeting the layer itself (a closure
// root), re-guarded ≥1 field.
//
// REF: src/nodes/PoseLayer.ts (weight/mute/solo; poseLayerWeightOf — the render's own read);
//      src/app/layerView.ts (PoseRowView — the row this sets); issues #1927, #1241, #1215.

import { z } from 'zod';
import type { MutatorDefinition } from '../types';
import type { ClosureSet, ClosureSpec } from '../../closure/types';
import type { DagState } from '../../../core/dag/state';
import type { Op } from '../../../core/dag/types';
import { POSE_LAYER_MODES, type PoseLayerParams } from '../../../nodes/PoseLayer';

/** The settable fields, in the order their ops are emitted. */
const FIELDS = ['weight', 'mute', 'solo', 'mode', 'name'] as const;
const NONE = 'provide at least one of weight / mute / solo / mode / name.';

const SetPoseLayerStateSpec = z
  .object({
    /** The PoseLayer whose state to set. */
    layerId: z.string().min(1),
    /** The layer's blend strength over the pose that arrives (0..1). */
    weight: z.number().min(0).max(1).optional(),
    /** Bypass the whole layer. */
    mute: z.boolean().optional(),
    /** Play this layer alone — every non-solo layer is silent while one is soloed (#1241). */
    solo: z.boolean().optional(),
    /** How the layer blends: override, additive (the UI's "combine"), or ik. */
    mode: z.enum(POSE_LAYER_MODES).optional(),
    /** The layer's name, as the tab and the stack panel show it. */
    name: z.string().min(1).optional(),
  })
  .refine((s) => FIELDS.some((f) => s[f] !== undefined), { message: NONE });
export type SetPoseLayerStateSpec = z.infer<typeof SetPoseLayerStateSpec>;

export const setPoseLayerStateMutator: MutatorDefinition<SetPoseLayerStateSpec> = {
  name: 'mutator.pose.setPoseLayerState',
  description:
    "Set a pose layer's weight, mute, solo, mode or name. " +
    'Weight is the blend strength over the arriving pose (0..1); mute bypasses the whole layer; ' +
    'solo plays this layer alone (every non-solo layer is silent while one is soloed); mode is ' +
    '"override", "additive" (shown as "combine" in the editor) or "ik". Provide at least one ' +
    'field; the others are left unchanged.',
  spec: SetPoseLayerStateSpec,
  specExample: {
    layerId: 'pose_layer_1',
    weight: 0.5,
  },
  contract: {
    requiredEdges: [],
    requiredNodeTypes: ['PoseLayer'],
    // Reweighting / muting / soloing a layer changes the fold result but no existing scene aspect
    // is directly rewritten (the member curves are untouched). All 8 preserved; the honest
    // discriminator vs setPoseMemberMode / setTrackState is requiredNodeTypes:['PoseLayer'].
    preserves: [
      'position',
      'rotation',
      'scale',
      'animation',
      'children',
      'material',
      'animation-shape',
      'keyframe-density',
    ],
    lossy: [
      {
        kind: 'prior-pose-layer-state',
        reason:
          'replaces the layer weight/mute/solo/mode/name; the prior layer state no longer renders.',
      },
    ],
  },
  buildClosureSpec(spec): ClosureSpec {
    return { rootSelectors: [spec.layerId], followedEdges: [] };
  },
  preconditions(spec, _closure, state) {
    const layer = state.nodes[spec.layerId];
    if (!layer) return { ok: false, reason: `layerId "${spec.layerId}" not in DAG.` };
    if (layer.type !== 'PoseLayer') {
      return {
        ok: false,
        reason: `layerId "${spec.layerId}" is ${layer.type}; expected a PoseLayer node.`,
      };
    }
    // Defense-in-depth vs the spec `.refine()` (fires only at safeParse): an all-undefined spec on
    // the validatePlan-direct path would emit empty ops (a silent no-op).
    if (!FIELDS.some((f) => spec[f] !== undefined)) return { ok: false, reason: NONE };
    return { ok: true };
  },
  build(spec, _closure: ClosureSet, _state: DagState): Op[] {
    // One setParam per provided field; deterministic order weight→mute→solo→mode→name.
    return FIELDS.filter((f) => spec[f] !== undefined).map(
      (f): Op => ({ type: 'setParam', nodeId: spec.layerId, paramPath: f, value: spec[f] }),
    );
  },
  advisories(spec, _closure, state) {
    // An ik layer with no chain hands the pose through untouched (`poseLayerIkProblem`): said, not
    // refused, as the tab's mode row allows it too. Add › IK (`mutator.rig.addIk`) names a chain.
    if (spec.mode !== 'ik') return [];
    const params = state.nodes[spec.layerId]?.params as Partial<PoseLayerParams> | undefined;
    return params?.ik
      ? []
      : [
          `"${spec.layerId}" names no chain to solve, so it changes nothing until one is set ` +
            '(mutator.rig.addIk adds an ik layer with its chain).',
        ];
  },
};
