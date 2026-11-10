// #1818 — the Material card in the running app: a Set Material added from the card, two
// materials wired into its list, and the route order changed on the card. The first material in
// the list is the one the cube wears (`materialSocket.ts`, `linkedMaterial`), so reordering the
// routes repaints the cube, and one undo puts it back. This is also where #1817's "reorder the
// routes of a group" is seen in the app: the constraints lane has no list socket to reorder.
//
// REF: src/app/DataStackCards.tsx (`MaterialCard`); src/app/StackPanel.tsx (the route ▲▼);
//      src/app/stackEdit.ts (`reorderRoutes`); src/nodes/SetMaterialOp.ts.

import type { Page } from '@playwright/test';
import { expect, test } from './_fixtures';
import { openInspectorSection } from './_inspectorSections';
import { addFromCard, rowIds, stackCard } from './_stackCard';

// #1952 — works inside the outliner / inspector, so it runs with both panels open (see _fixtures).
test.use({ sidePanels: 'open' });

interface NodeRef {
  node: string;
  socket: string;
}
interface W {
  __basher_selection: { getState: () => { select: (id: string) => void } };
  __basher_dag: {
    getState: () => {
      state: {
        outputs: { scene?: { node: string } };
        nodes: Record<string, { inputs: Record<string, NodeRef | NodeRef[]> }>;
      };
      dispatchAtomic: (ops: unknown[], source?: string, label?: string) => void;
      undo: () => void;
    };
  };
  __basher_mesh_material?: (id: string) => { roughness: number; color: string } | null;
}

const CUBE = 'p1818_cube';
const DATA = 'p1818_data';
const RED = '#ff2200';
const BLUE = '#2244ff';

const wornColor = (page: Page) =>
  page.evaluate((id) => (window as unknown as W).__basher_mesh_material?.(id)?.color ?? null, CUBE);
const materialList = (page: Page, op: string) =>
  page.evaluate((id) => {
    const wired = (window as unknown as W).__basher_dag.getState().state.nodes[id].inputs.material;
    return (Array.isArray(wired) ? wired : [wired]).map((r) => r.node);
  }, op);

test('the Material card adds a Set Material, and reordering its routes repaints the cube', async ({
  page,
}) => {
  await page.goto('/');
  const layout = page.getByTestId('layout');
  const starter = page.getByRole('button', { name: /Open example Starter Scene/i });
  await Promise.race([
    layout.waitFor({ timeout: 15_000 }).catch(() => undefined),
    starter.waitFor({ timeout: 15_000 }).catch(() => undefined),
  ]);
  if (await starter.isVisible().catch(() => false)) await starter.click();
  await expect(layout).toBeVisible({ timeout: 10_000 });
  await page.waitForFunction(() => {
    const w = window as unknown as W;
    return Boolean(
      w.__basher_selection &&
      w.__basher_mesh_material &&
      w.__basher_dag?.getState().state.outputs.scene,
    );
  });

  // A cube and two materials, red and blue.
  await page.evaluate(
    ({ cube, data, red, blue }) => {
      const dag = (window as unknown as W).__basher_dag.getState();
      const scene = dag.state.outputs.scene!.node;
      const material = (name: string, color: string) => ({
        type: 'addNode',
        nodeId: name,
        nodeType: 'Material',
        params: { material: { name, base: { color }, specular: { roughness: 0.5 } } },
      });
      dag.dispatchAtomic(
        [
          { type: 'addNode', nodeId: data, nodeType: 'BoxData', params: { size: [1, 1, 1] } },
          { type: 'addNode', nodeId: cube, nodeType: 'Object', params: { position: [3, 0, 0] } },
          {
            type: 'connect',
            from: { node: data, socket: 'out' },
            to: { node: cube, socket: 'data' },
          },
          {
            type: 'connect',
            from: { node: cube, socket: 'out' },
            to: { node: scene, socket: 'children' },
          },
          material('p1818_red', red),
          material('p1818_blue', blue),
        ],
        'e2e',
        'p1818 fixture',
      );
    },
    { cube: CUBE, data: DATA, red: RED, blue: BLUE },
  );

  // The card on the cube, empty, and "+ add" offers Set Material.
  await page.evaluate(
    (c) => (window as unknown as W).__basher_selection.getState().select(c),
    CUBE,
  );
  await openInspectorSection(page, 'material');
  const card = stackCard(page, 'material-op');
  await expect(card).toBeVisible();
  await expect(card).toContainText('No material operators.');
  await addFromCard(page, 'material-op', 'SetMaterialOp');
  await expect.poll(() => rowIds(card, 'material-op')).toHaveLength(1);
  const [op] = await rowIds(card, 'material-op');

  // Red first, then blue: the cube wears red.
  await page.evaluate((id) => {
    const dag = (window as unknown as W).__basher_dag.getState();
    dag.dispatchAtomic(
      [
        {
          type: 'connect',
          from: { node: 'p1818_red', socket: 'out' },
          to: { node: id, socket: 'material' },
        },
        {
          type: 'connect',
          from: { node: 'p1818_blue', socket: 'out' },
          to: { node: id, socket: 'material' },
        },
      ],
      'e2e',
      'wire two materials',
    );
  }, op);
  expect(await materialList(page, op)).toEqual(['p1818_red', 'p1818_blue']);
  await expect.poll(() => wornColor(page)).toBe(RED);

  // The card shows the two routes; the first can't go earlier and the last can't go later.
  const downs = card.locator(`[data-testid^="material-op-route-down-"]`);
  const ups = card.locator(`[data-testid^="material-op-route-up-"]`);
  await expect(downs).toHaveCount(2);
  await expect(ups.first()).toBeDisabled();
  await expect(downs.last()).toBeDisabled();

  // Red later in the list: blue is first, and the cube wears blue.
  await downs.first().click();
  expect(await materialList(page, op)).toEqual(['p1818_blue', 'p1818_red']);
  await expect.poll(() => wornColor(page)).toBe(BLUE);
  await card.screenshot({ path: test.info().outputPath('p1818-material-card-reordered.png') });

  // One undo puts the order, and the colour, back.
  await page.evaluate(() => (window as unknown as W).__basher_dag.getState().undo());
  expect(await materialList(page, op)).toEqual(['p1818_red', 'p1818_blue']);
  await expect.poll(() => wornColor(page)).toBe(RED);
});
