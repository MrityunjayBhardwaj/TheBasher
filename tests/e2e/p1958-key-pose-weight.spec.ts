// #1958 — keying a pose layer's weight keys it where the layer keeps it.
//
// The native skinned bar imports as an armature whose pose reads a base layer. A layer is added in
// the inspector's Anim Layers tab (#1988) and its weight set to 0.4 on the shared mix bar. Then I
// over the mix bar (and, at another frame, the diamond) keys it: the key lands inside the layer, in
// its `weight` curve at the playhead, no channel node is made beside it, and the diamond lights. One
// I is one undo step.

import type { Page } from '@playwright/test';
import { test, expect } from './_fixtures';

interface Node {
  type: string;
  inputs: Record<string, unknown>;
  params: Record<string, unknown>;
}
interface W {
  __basher_dag: {
    getState: () => {
      state: { outputs: { scene?: { node: string } }; nodes: Record<string, Node> };
      dispatchAtomic: (ops: unknown[], who: string, label: string) => void;
    };
  };
  __basher_selection: { getState: () => { select: (id: string | null) => void } };
  __basher_time: { getState: () => { setTime: (s: number) => void } };
}

async function importBar(page: Page): Promise<{ armature: string; base: string }> {
  return page.evaluate(async () => {
    const w = window as unknown as W;
    const native = await import('/src/core/import/nativeGltfImport.ts');
    const buffer = await fetch('/assets/skinned-bar.glb').then((r) => r.arrayBuffer());
    const dag = w.__basher_dag.getState();
    const result = await native.buildNativeGltfImportOps({
      buffer,
      assetRef: 'user-imports/p1958/skinned-bar.glb',
      sceneNodeId: dag.state.outputs.scene!.node,
      storeImage: async () => 'unused',
    });
    if ('refused' in result) throw new Error(result.refused);
    dag.dispatchAtomic(result.ops, 'user', 'import gltf (native, skinned)');
    const nodes = w.__basher_dag.getState().state.nodes;
    const mod = Object.values(nodes).find((n) => n.type === 'ArmatureModifier')!;
    const armature = (mod.inputs.armature as { node: string }).node;
    const base = (nodes[armature].inputs.pose as { node: string }).node;
    return { armature, base };
  });
}

const select = (page: Page, id: string | null) =>
  page.evaluate((x) => (window as unknown as W).__basher_selection.getState().select(x), id);

/** The pose layers on the armature's wire, from the Object down. */
const chain = (page: Page, armature: string) =>
  page.evaluate((id) => {
    const nodes = (window as unknown as W).__basher_dag.getState().state.nodes;
    const out: string[] = [];
    let at = (nodes[id].inputs.pose as { node?: string } | undefined)?.node;
    while (at && nodes[at]?.type === 'PoseLayer') {
      out.push(at);
      at = (nodes[at].inputs.pose as { node?: string } | undefined)?.node;
    }
    return out;
  }, armature);

const params = (page: Page, id: string) =>
  page.evaluate((x) => (window as unknown as W).__basher_dag.getState().state.nodes[x]?.params, id);

async function openTab(page: Page) {
  await page.getByTestId('stack-frame-tab-animLayers').click();
  await expect(page.getByTestId('anim-layer-stack')).toBeVisible();
}

async function addLayer(page: Page) {
  await page.getByTestId('anim-layer-add-first').click();
  await page.getByTestId('anim-layer-offer-PoseLayer').click();
}

test.use({ sidePanels: 'open' });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('layout')).toBeVisible({ timeout: 60_000 });
});

const weightKeys = (page: Page, id: string) =>
  page.evaluate((x) => {
    const p = (window as unknown as W).__basher_dag.getState().state.nodes[x].params as {
      channels?: { component: string; keyframes: { time: number; value: number }[] }[];
    };
    return (p.channels ?? [])
      .filter((c) => c.component === 'weight')
      .map((c) => c.keyframes.map((k) => [k.time, k.value]));
  }, id);
const channelNodes = (page: Page) =>
  page.evaluate(
    () =>
      Object.values((window as unknown as W).__basher_dag.getState().state.nodes).filter((n) =>
        n.type.startsWith('KeyframeChannel'),
      ).length,
  );

test('I over a pose layer’s weight keys it inside the layer, at the playhead (#1958)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { armature } = await importBar(page);
  await select(page, armature);
  await openTab(page);
  await addLayer(page);
  const [layer] = await chain(page, armature);
  // The added layer is not auto-selected (the shared panel leaves the selection be); pick it so its
  // mix bar shows, then set the weight there.
  await select(page, layer);
  const amount = page.getByTestId('anim-layer-mix-amount');
  await amount.fill('0.4');
  await amount.blur();
  await expect.poll(async () => (await params(page, layer))?.weight).toBe(0.4);
  const channelsBefore = await channelNodes(page);

  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0.5));
  // Typing left the field focused; blur so I is a shortcut, not a keystroke in the field.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // #1845 — I over the mix bar keys the layer's weight at the playhead.
  await page.getByTestId('anim-layer-mix-amount').hover();
  await page.keyboard.press('i');
  await expect.poll(() => weightKeys(page, layer)).toEqual([[[0.5, 0.4]]]);
  expect(await channelNodes(page), 'no channel node beside the layer').toBe(channelsBefore);
  const diamond = page
    .getByTestId('anim-layer-mix')
    .getByTestId(`inspector-diamond-${layer}-weight`);
  await expect(diamond).toHaveText('◆');

  // The diamond keys too, at another frame, on the same curve.
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(1));
  await diamond.click();
  await expect
    .poll(() => weightKeys(page, layer))
    .toEqual([
      [
        [0.5, 0.4],
        [1, 0.4],
      ],
    ]);

  // One key is one undo step.
  await page.keyboard.press('Meta+z');
  await expect.poll(() => weightKeys(page, layer)).toEqual([[[0.5, 0.4]]]);
  await page.getByTestId('anim-layer-stack').screenshot({
    path: test.info().outputPath('p1958-weight-keyed.png'),
  });
});
