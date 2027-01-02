import { describe, expect, it } from 'vitest';

import { PaperBookWrite, PaperLeaf, PaperLeafCancel, PaperLeavesQuery } from '../src/paper-book';

const typed = { locationId: 'loc_hat', prefix: 'hb/', first: '0001', last: '0100' };
const codes = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
	result.error?.issues.map((issue) => issue.message) ?? [];

describe('a paper invoice book as typed', () => {
	it('keeps the prefix as printed, in capitals, and the leaves with their zeros', () => {
		expect(PaperBookWrite.parse(typed)).toEqual({ ...typed, prefix: 'HB/', revision: null });
	});

	it('takes only what rule 46(b) lets a number have: letters, digits, a slash and a dash', () => {
		for (const prefix of ['HB/', 'HB-', 'HB/26-27/', 'H1'])
			expect(PaperBookWrite.safeParse({ ...typed, prefix }).success, prefix).toBe(true);
		for (const prefix of ['', '1B/', '/HB', 'H B/', 'HB#', 'এইচ/'])
			expect(codes(PaperBookWrite.safeParse({ ...typed, prefix })), prefix).toEqual(['prefix_shape']);
	});

	it('takes a leaf only as digits', () => {
		for (const first of ['', '1a', '-1', '123456789'])
			expect(codes(PaperBookWrite.safeParse({ ...typed, first })), first).toEqual(['leaf_digits']);
	});
});

describe('a leaf', () => {
	const line = { bookId: 'pb_1', leaf: 41, number: 'HB/0041', at: '2026-12-14T06:00:00.000Z', by: 'adm_1' };

	it('is entered as an invoice, or cancelled with a reason', () => {
		expect(
			PaperLeaf.safeParse({ ...line, state: 'used', orderId: 'ord_1', invoiceId: 'inv_1', reportedLater: true })
				.success,
		).toBe(true);
		expect(PaperLeaf.safeParse({ ...line, state: 'cancelled', reason: 'Spoilt' }).success).toBe(true);
		expect(PaperLeaf.safeParse({ ...line, state: 'cancelled' }).success).toBe(false);
	});

	it('is cancelled only with a reason', () => {
		expect(PaperLeafCancel.safeParse({ reason: ' no ' }).success).toBe(false);
		expect(PaperLeafCancel.parse({ reason: ' Wrong amount written ' })).toEqual({ reason: 'Wrong amount written' });
	});

	it('is listed twenty to a page unless another number is asked for', () => {
		expect(PaperLeavesQuery.parse({})).toEqual({ tab: 'all', page: 1, pageSize: 20 });
		expect(PaperLeavesQuery.parse({ tab: 'missing', page: '2', pageSize: '6' })).toEqual({
			tab: 'missing',
			page: 2,
			pageSize: 6,
		});
	});
});
