import { describe, expect, it } from 'vitest';

import { itemRows, leftOutWhy, swappedWords } from './order-line-trail';

import type { OrderLine, OrderLineTrailRow } from '@saha-textile/contracts';

/** The items table of the order page: what goes, what was left out and why (Order to Invoice brief, picture 5). */

const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}(${Object.values(params).join('|')})` : key;
const line = (lineId: string | undefined, sku: string) => ({ lineId, sku, quantity: 2 }) as unknown as OrderLine;
const trail = (lineId: string, part: string, patch: Record<string, unknown> = {}) =>
	({ lineId, part, leftOut: [], swapped: [], ...patch }) as unknown as OrderLineTrailRow;
const piece = (reason: string, comment: string | null = null) => ({ reason, comment, quantity: 1 });

describe('the items table’s rows', () => {
	it('shows a line with pieces left out as two rows, and any other line once', () => {
		const lines = [line('l1', 'TANT-1'), line(undefined, 'TANT-2')];
		expect(
			itemRows(lines, [trail('l1', 'going'), trail('l1', 'leftOut'), trail('TANT-2', 'going')]).map((r) => r.key),
		).toEqual(['l1:going', 'l1:leftOut', 'TANT-2:going']);
	});

	it('draws a line whole when the answer carries no trail', () => {
		const rows = itemRows([line('l1', 'TANT-1'), line(undefined, 'TANT-2')], undefined);
		expect(rows.map((r) => [r.key, r.row])).toEqual([
			['l1', null],
			['TANT-2', null],
		]);
	});

	it('says each reason once, and staff’s own words for Other', () => {
		const row = trail('l1', 'leftOut', {
			leftOut: [
				piece('damaged'),
				piece('damaged'),
				piece('other', 'Wrong border'),
				piece('other', 'Wrong border'),
				piece('other', 'Ink on the pallu'),
				piece('other'),
			],
		});
		expect(leftOutWhy(row, t)).toBe('sn_reason_damaged · Wrong border · Ink on the pallu · sn_reason_other');
	});

	it('says why a piece was swapped, and nothing when none was', () => {
		expect(swappedWords(trail('l1', 'going'), t)).toBeNull();
		expect(
			swappedWords(
				trail('l1', 'going', { swapped: [piece('stained'), piece('other', 'Loose thread'), piece('other')] }),
				t,
			),
		).toBe('ord_line_swapped(mi_why_stained, Loose thread, mi_why_other)');
	});
});
