// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import { openPage } from '@shared/ui/read-failed/read-failed.testing';

import { Held } from './held';

import type { StockHold } from '@saha-textile/contracts';

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const hold = (over: Partial<StockHold>): StockHold => ({
	id: 'hold_1',
	variantId: 'var_1',
	productId: 'prd_1',
	sku: 'KATA-1001',
	title: 'Katan silk saree',
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece',
	quantity: 1,
	reason: 'damaged',
	note: '',
	since: '2026-12-31T06:00:00.000Z',
	byName: null,
	status: 'open',
	overdue: false,
	...over,
});

it('keeps a document number of a held piece’s note on one line, and the reminder under the note', async () => {
	const shop = new ShopAnswers();
	const items = [
		hold({ note: 'Stained <front>, SN/26-27/000001', overdue: true }),
		hold({ id: 'hold_2', note: 'For the photos' }),
	];
	shop.answers.set('stock/held', { items, total: 2, counts: { all: 2 }, reminderDays: 30 });
	const { el } = await openPage(shop, { type: Held });
	const [late, plain] = [...el.querySelectorAll('tbody td:nth-child(6)')];
	expect(late?.querySelector('.text-nowrap')?.textContent).toBe('SN/26-27/000001');
	expect([...(late?.children ?? [])].map((part) => part.textContent?.trim())).toEqual([
		'Stained <front>, SN/26-27/000001',
		expect.stringContaining('held_past_reminder'),
	]);
	expect(plain?.textContent?.trim()).toBe('For the photos');
	expect(plain?.querySelector('.text-nowrap')).toBeNull();
});
