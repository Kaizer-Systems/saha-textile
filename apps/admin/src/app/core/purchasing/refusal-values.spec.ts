import { describe, expect, it } from 'vitest';

import { ShortDateTimePipe, apiIssueParams, itemCell, quantity, refusalValues, rupees } from './purchasing-format';

/** The figures a refusal carries, and the amounts beside them, as the purchases and stock screens write them. */

const words = (key: string, params: Record<string, string>) => `${params['value']} ${key}`;

describe('the values a refusal carries', () => {
	it('are its texts and numbers; anything else is left out', () => {
		const error = {
			error: {
				issues: [
					{ code: 'x', params: { freeQty: 3, bookOn: '2026-12-01', nested: { a: 1 }, none: null, on: true } },
				],
			},
		};
		expect(apiIssueParams(error)).toEqual({ freeQty: 3, bookOn: '2026-12-01' });
		expect(apiIssueParams({ error: { issues: [{ code: 'x' }] } })).toEqual({});
	});

	it('are written by the ending of their names: a quantity, rupees, a day; anything else as it is', () => {
		expect(
			refusalValues({ freeQty: 1200, leftINR: 1500, openOn: '2026-12-01', number: 'PE/26-27/000004' }, words),
		).toEqual({ free: '1200', left: '₹1,500', open: '1 Dec 2026', number: 'PE/26-27/000004' });
	});

	it('count fabric in metres', () => {
		expect(refusalValues({ soldBy: 'metre', freeQty: 425 }, words)).toEqual({
			soldBy: 'metre',
			free: '42.5 unit_metres',
		});
	});
});

describe('amounts and items', () => {
	it('write rupees and quantities, and a dash for an amount nobody gave', () => {
		expect([rupees(9_295.61), rupees(null), rupees(undefined)]).toEqual(['₹9,295.61', '—', '—']);
		expect([quantity(7), quantity(425, 'metre')]).toEqual(['7', '42.5 m']);
	});

	it('draw an item’s options beside its SKU, escaped', () => {
		const cell = itemCell({
			imageUrl: null,
			title: 'Silk',
			sku: 'ST-1',
			optionsLabel: 'Red & gold',
			note: ['A', 'B'],
		});
		expect(cell).toContain('ST-1 · Red &amp; gold');
		expect(cell).toContain('<div class="small text-muted">A</div><div class="small text-muted">B</div>');
	});

	it('write a day with its time in India, as a page shows it', () => {
		const pipe = new ShortDateTimePipe();
		expect(pipe.transform('2026-11-30T19:00:00.000Z')).toMatch(/^1 Dec 2026, 12:30\sam$/);
		expect(pipe.transform(null)).toBe('—');
	});
});
