import { expect, test } from '@playwright/test';
import { canvasSurface, card, dragCanvas, newBoard, openCanvas, seed } from './canvas';

test('write, move and select canvas cards, then undo the move', async ({ page, request }) => {
    const board = await newBoard(request);
    const [reference] = seed(board, [{ x: 360, y: 160, markdown: 'Existing idea' }]);
    const { errors } = await openCanvas(page, board, 1);
    const surface = canvasSurface(page);
    await surface.click({ position: { x: 150, y: 310 } });
    const editor = surface.locator('.tiptap');
    await expect(editor).toBeFocused();
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await expect(editor).toHaveJSProperty('textContent', '');
    await page.keyboard.type('Launch checklist');
    await page.keyboard.press('Escape');
    await expect(surface.locator('.tiptap')).toHaveCount(0);

    const written = surface.locator('[data-card]').filter({ hasText: 'Launch checklist' });
    const start = (await written.boundingBox())!;
    await dragCanvas(page, { x: start.x + 16, y: start.y + 14 }, { x: start.x + 110, y: start.y + 80 });
    await expect.poll(async () => Math.round((await written.boundingBox())!.x - start.x)).toBe(94);
    await card(page, reference.id).click({ modifiers: ['Shift'] });
    await expect(surface.locator('[data-card][data-chosen]')).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.getByRole('combobox', { name: 'Ask about 2 objects' })).toBeFocused();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Hand', exact: true }).click();
    await expect(surface).toHaveAttribute('data-tool', 'hand');
    await page.keyboard.press('ControlOrMeta+Enter');
    const ask = page.getByRole('combobox', { name: 'Ask about 2 objects' });
    await expect(ask).toBeFocused();
    await ask.press('Tab');
    await expect(ask).not.toBeFocused();
    await ask.click();
    await expect(ask).toBeFocused();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => Math.round((await written.boundingBox())!.x - start.x)).toBe(0);
    await expect(written).toContainText('Launch checklist');
    expect(errors).toEqual([]);
});
