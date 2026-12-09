// editPoseLayerStack — add, delete or move a pose layer in a character's stack (#1927).
//
// The agent's door to the Anim Layers tab's own edits: + Add Layer, Delete and the ▲ ▼ / PageUp /
// PageDown move. Both roads call the tab's plans (`addLayerPlan`, `deleteLayerPlan`,
// `moveLayerPlan` in `src/timeline/animLayersModel.ts`), which are the shared stack edit
// (`planStackEdit`) on the Object's `pose` lane, so a layer the agent adds, drops or moves is the
// same graph surgery, in one undo step, with the same refusals (the locked base, already on top).
// UI == agent == render.
//
// One verb with an `edit` field rather than one per operation, as `editSkeleton` is: they share an
// anchor (the armature Object), a scope (its pose chain) and a write (the lane's wiring), and the
// catalog stays one entry. A layer's own settings — weight, mute, solo, mode, name — are
// `mutator.pose.setPoseLayerState`, as the tab's settings rows are the layer's own params.
//
// REF: src/timeline/animLayersModel.ts (the plans); src/app/stackEdit.ts (the shared stack edit);
//      src/agent/mutators/builders/editSkeleton.ts (the one-verb precedent); issue #1927.

import { z } from 'zod';
import type { MutatorDefinition } from '../types';
import type { ClosureSpec } from '../../closure/types';
import type { DagState } from '../../../core/dag/state';
import type { Op } from '../../../core/dag/types';
import {
  addLayerPlan,
  deleteLayerPlan,
  moveLayerPlan,
  type AnimLayerPlan,
} from '../../../timeline/animLayersModel';

const LayerId = z.string().min(1);

const Edit = z.discriminatedUnion('op', [
  /** A new pose layer on top of the stack (applied last): override, weight 1, no bones. */
  z.object({ op: z.literal('add') }),
  /** The layer goes and the pose wire joins back up around it. Never the base. */
  z.object({ op: z.literal('delete'), layer: LayerId }),
  /** Up is toward the top (applied later). A layer never goes under the base. */
  z.object({
    op: z.literal('move'),
    layer: LayerId,
    to: z.enum(['up', 'down', 'top', 'bottom']),
  }),
]);

const EditPoseLayerStackSpec = z.object({
  /** The character's armature Object (an Object whose data is a Skeleton). */
  object: z.string().min(1),
  edit: Edit,
});
export type EditPoseLayerStackSpec = z.infer<typeof EditPoseLayerStackSpec>;

/** The tab's plan for this edit: the same function the tab's button runs. */
export function poseLayerStackPlan(spec: EditPoseLayerStackSpec, state: DagState): AnimLayerPlan {
  const { edit } = spec;
  if (edit.op === 'add') return addLayerPlan(state, spec.object);
  if (edit.op === 'delete') return deleteLayerPlan(state, spec.object, edit.layer);
  return moveLayerPlan(state, spec.object, edit.layer, edit.to);
}

export const editPoseLayerStackMutator: MutatorDefinition<EditPoseLayerStackSpec> = {
  name: 'mutator.pose.editPoseLayerStack',
  // The first sentence is the picker payload: it ends before a capital.
  description:
    "Add, delete or move a pose layer in a character's layer stack (top applied last). " +
    '`object` is the armature Object. `edit.op`: "add" puts a new layer on top (override, ' +
    'weight 1, no bones, so nothing moves yet; its id comes back in the warnings); "delete" ' +
    'removes `edit.layer` and joins the pose wire around it; "move" sends `edit.layer` `to` ' +
    '"up" / "down" / "top" / "bottom". The base layer (the character\'s own motion) is locked: ' +
    "never deleted or moved, and nothing goes under it. Set a layer's weight, mute, solo, mode " +
    'or name with mutator.pose.setPoseLayerState.',
  spec: EditPoseLayerStackSpec,
  specExample: { object: 'node_id', edit: { op: 'add' } },
  contract: {
    requiredEdges: ['pose'],
    // The anchor is a character's armature Object; its pose chain is what is rewired.
    requiredNodeTypes: ['Object'],
    // Not `animation`: a delete drops a layer's keys from the fold and a move changes which layer
    // is applied last. Nothing about the Object's transform, material or children changes.
    preserves: ['position', 'rotation', 'scale', 'material', 'children'],
    lossy: [
      {
        kind: 'pose-layer-stack',
        reason:
          'a delete removes the layer and its keys; a move changes the order the layers apply in.',
      },
    ],
  },
  buildClosureSpec(spec): ClosureSpec {
    // The new layer's id is fresh (an addNode), so the gates admit it without naming it here.
    return { rootSelectors: [spec.object], followedEdges: ['pose'] };
  },
  preconditions(spec, _closure, state) {
    if (!state.nodes[spec.object]) {
      return { ok: false, reason: `object "${spec.object}" not in DAG.` };
    }
    const plan = poseLayerStackPlan(spec, state);
    return plan.ok ? { ok: true } : { ok: false, reason: plan.reason };
  },
  build(spec, _closure, state): Op[] {
    const plan = poseLayerStackPlan(spec, state);
    return plan.ok ? [...plan.ops] : [];
  },
  advisories(spec, _closure, state) {
    const plan = poseLayerStackPlan(spec, state);
    if (!plan.ok) return [];
    const { edit } = spec;
    if (edit.op === 'add') return [`added pose layer "${plan.nodeId}" on top of the stack`];
    if (edit.op === 'delete') return [`deleted pose layer "${plan.nodeId}"`];
    return [`moved pose layer "${plan.nodeId}" ${edit.to}`];
  },
};
