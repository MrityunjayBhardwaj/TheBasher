// #1818 — reaching the Modifiers, Material and Constraints cards, which the one stack panel draws.
//
// A row is still `<prefix>-row-<nodeId>`, and its mute, ▲, ▼ and ✕ are still `<prefix>-mute-<id>`,
// `-up-`, `-down-` and `-remove-` (▲ ▼ + ⧉ ✕ only on the selected row since #1894 S2). Two things moved: the card is `<prefix>-panel`, and adding is two
// clicks, "+ add" and then the offer, as the panel's menu reads. The top row is applied last
// (2026-11-13), so ▲ is "applied later" and ▼ "applied earlier".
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
 * Selects a row the way a person does, by clicking its name. The edits (▲ ▼ + ⧉ ✕) are the
 * selected row's toolbar alone (#1894 S2), so a row must be selected before they can be clicked,
 * and the card must still be there once it is.
 */
export async function selectRow(row: Locator): Promise<void> {
  await row.locator('button').first().click();
}

/** Clicks one of the `nth` row's edits (`remove`, `up`, `down`, `add`, `duplicate`), top to bottom. */
export async function clickRowEdit(
  card: Locator,
  prefix: string,
  edit: 'remove' | 'up' | 'down' | 'add' | 'duplicate',
  nth = 0,
): Promise<void> {
  const row = card.locator(`[data-testid^="${prefix}-row-"]`).nth(nth);
  await selectRow(row);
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
 * applied last, and returns the new step's id. The top row is applied last, so it lands on top: on
 * an empty lane through the lane's "+ add", otherwise through the top row's "+".
 */
export async function addConstraint(page: Page, objectId: string, type: string): Promise<string> {
  await openInspectorSection(page, 'stack');
  const card = stackCard(page, 'constraint-chain');
  await expect(card).toBeVisible();
  const before = await rowIds(card, 'constraint-chain');
  const empty = page.getByTestId(`constraint-chain-empty-${objectId}-constraints`);
  if ((await empty.count()) > 0) await empty.click();
  else await clickRowEdit(card, 'constraint-chain', 'add', 0);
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
