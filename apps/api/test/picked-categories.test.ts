import type { TransactionContext } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from '../src/catalog/picked-categories';

/** Saving what names categories, in one step with a hold on them. */
describe('a save that comes to name categories', () => {
	const STEP = { step: 1 } as unknown as TransactionContext;
	const build = (...there: string[]) => {
		const hold = vi.fn(async (ids: readonly string[], _context?: TransactionContext) =>
			ids.filter((id) => there.includes(id)),
		);
		const picked = new PickedCategories({ hold }, {
			withTransaction: (work: (context: TransactionContext) => Promise<unknown>) => work(STEP),
		} as never);
		return { hold, picked, save: vi.fn(async () => 'saved') };
	};

	it('holds them in its step and is made while each is there', async () => {
		const { hold, picked, save } = build('silk', 'tant');
		const whenGone = vi.fn(() => null);
		expect(await picked.holding(['silk', 'tant', 'silk'], whenGone, save)).toBe('saved');
		expect(hold).toHaveBeenCalledExactlyOnceWith(['silk', 'tant', 'silk'], STEP);
		expect(save).toHaveBeenCalledExactlyOnceWith([], STEP);
		expect(whenGone).not.toHaveBeenCalled();
	});

	it('is refused by one that is gone, unless it goes on without it', async () => {
		const { picked, save } = build('silk');
		const refused = picked.holding(['silk', 'linen', 'linen'], () => pickedCategoryGone('scope'), save);
		await expect(refused).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'picked_category_not_found', path: 'scope' }] },
		});
		expect(save).not.toHaveBeenCalled();
		const whenGone = vi.fn(() => null);
		expect(await picked.holding(['silk', 'linen', 'linen'], whenGone, save)).toBe('saved');
		expect(whenGone).toHaveBeenCalledExactlyOnceWith(['linen']);
		expect(save).toHaveBeenCalledExactlyOnceWith(['linen'], STEP);
	});

	it('names anew only what was not named before', () => {
		expect(newlyNamed(['silk'], ['tant', 'silk', 'linen'])).toEqual(['tant', 'linen']);
	});

	it('is made as it is by a service without a database behind it', async () => {
		const save = vi.fn(async () => 'saved');
		expect(await HOLDING_NOTHING.holding(['gone'], () => new Error('never asked'), save)).toBe('saved');
		expect(save).toHaveBeenCalledExactlyOnceWith([]);
	});
});
