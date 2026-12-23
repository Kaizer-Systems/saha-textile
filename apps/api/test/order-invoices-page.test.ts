import { describe, expect, it } from 'vitest';

import { InvoicesService } from '../src/invoicing/invoices.service';

/** Order to Invoice brief, picture 17: the order page's Tax invoice card names the place each invoice went from. */

const service = (invoices: { id: string; locationId: string }[]) =>
	new InvoicesService(
		{ listForOrder: async () => invoices } as never,
		{} as never,
		{
			list: async () => [
				{ id: 'loc_bar', name: 'Barasat warehouse' },
				{ id: 'loc_hp', name: 'Hindustan Park shop' },
			],
		} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
	);

describe('the order page’s invoices (picture 17)', () => {
	it('names the place each invoice went from, read now, and leaves it empty for a place no longer listed', async () => {
		const page = await service([
			{ id: 'ti_1', locationId: 'loc_bar' },
			{ id: 'ti_2', locationId: 'loc_hp' },
			{ id: 'ti_3', locationId: 'loc_gone' },
		]).listForOrderPage('ord_1');
		expect(page.map((invoice) => [invoice.id, invoice.locationName])).toEqual([
			['ti_1', 'Barasat warehouse'],
			['ti_2', 'Hindustan Park shop'],
			['ti_3', ''],
		]);
	});
});
