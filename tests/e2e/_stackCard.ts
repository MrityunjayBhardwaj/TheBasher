// #1818 — reaching the Modifiers, Material and Constraints cards, which the one stack panel draws.
//
// A row is still `<prefix>-row-<nodeId>`, and its mute, ▲, ▼ and ✕ are still `<prefix>-mute-<id>`,
// `-up-`, `-down-` and `-remove-`. Two things moved: the card is `<prefix>-panel`, and adding is two
// clicks, "+ add" and then the offer, as the panel's menu reads. ▲ is now "applied earlier": the
// cards read in apply order, first applied on top.
//
// REF: src/app/StackPanel.tsx; src/app/DataStackCards.tsx.

import type { Locator, Page } from '@playwright/test';
import { expect } from './_fixtures';
import { openInspectorSection } from './_inspectorSections';

/** The card drawn by the stack panel under `prefix` ('modifier', 'material-op'). */
export function stackCard(page: Page, prefix: string): Locator {
  return page.getByTestId(`${prefix}-panel`);
}

/** Adds an operator of `type` from a card's "+ add" menu, applied last (right under the object). */
export async function addFromCard(page: Page, prefix: string, type: string): Promise<void> {
  await page.getByTestId(`${prefix}-add-first`).click();
  await page.getByTestId(`${prefix}-offer-${type}`).click();
}

/**
 * Clicks one of a row's edits (`remove`, `up`, `down`, `add`), which stay hidden until a person
 * points at the row: hover the `nth` row the card draws, top to bottom, then click it there.
 */
export async function clickRowEdit(
  card: Locator,
  prefix: string,
  edit: 'remove' | 'up' | 'down' | 'add',
  nth = 0,
): Promise<void> {
  const row = card.locator(`[data-testid^="${prefix}-row-"]`).nth(nth);
  await row.hover();
  await row.locator(`[data-testid^="${prefix}-${edit}-"]`).click();
}

/** The node ids of the rows a card draws, top to bottom. */
export async function rowIds(card: Locator, prefix: string): Promise<string[]> {
  const ids = await card
    .locator(`[data-testid^="${prefix}-row-"]`)
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''));
  return ids.map((id) => id.slice(`${prefix}-row-`.length));
}

/**
 * Adds a constraint of `type` to the selected object `objectId` from its Constraints card,
 * applied last, and returns the new step's id. The card reads in apply order, so it lands at the
 * bottom: on an empty lane through the lane's "+ add", otherwise through the last row's "+".
 */
export async function addConstraint(page: Page, objectId: string, type: string): Promise<string> {
  await openInspectorSection(page, 'stack');
  const card = stackCard(page, 'constraint-chain');
  await expect(card).toBeVisible();
  const before = await rowIds(card, 'constraint-chain');
  const empty = page.getByTestId(`constraint-chain-empty-${objectId}-constraints`);
  if ((await empty.count()) > 0) await empty.click();
  else await clickRowEdit(card, 'constraint-chain', 'add', before.length - 1);
  await page.getByTestId(`constraint-chain-offer-${type}`).click();
  // The first constraint also brings the object's own transform onto the lane as a row, so the new
  // step is told by its type, not by how many rows were added.
  const added = async () =>
    (await rowIds(card, 'constraint-chain')).filter(
      (id) => !before.includes(id) && id.startsWith(type),
    );
  await expect.poll(async () => (await added()).length).toBe(1);
  return (await added())[0];
}
