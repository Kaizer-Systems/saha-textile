import { describe, expect, it } from 'vitest';

import { StockOutNote, StockOutRowWrite } from '../src/stock-out-notes';

describe('stock-out notes (Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('needs a reason for a piece that can’t go, and a comment for "Other"', () => {
		expect(StockOutRowWrite.parse({ check: 'good', revision: 0 })).toMatchObject({ reason: null, outcome: null });
		expect(StockOutRowWrite.safeParse({ check: 'cant_go', revision: 0 }).error?.issues[0]?.message).toBe(
			'stock_out_reason_needed',
		);
		expect(
			StockOutRowWrite.safeParse({ check: 'cant_go', reason: 'other', revision: 0 }).error?.issues[0]?.message,
		).toBe('stock_out_comment_needed');
		expect(
			StockOutRowWrite.parse({
				check: 'cant_go',
				reason: 'damaged',
				comment: 'Tear near border',
				outcome: 'leave_out',
				revision: 2,
			}),
		).toMatchObject({ reason: 'damaged', outcome: 'leave_out' });
	});

	it('reads a saved note with its defaults', () => {
		const note = StockOutNote.parse({
			id: 'sn_1',
			number: 'SN/26-27/000001',
			orderId: 'ord_1',
			orderNumber: 'ST-2612-257560',
			locationId: 'loc_bar',
			rows: [{ rowId: 'a~1', lineId: 'a', variantId: 'v1', quantity: 1 }],
			createdAt: '2026-12-22T00:40:00.000Z',
			createdBy: 'adm_1',
			updatedAt: '2026-12-22T00:40:00.000Z',
		});
		expect(note).toMatchObject({ status: 'open', invoiceId: null, revision: 0 });
		expect(note.rows[0]).toMatchObject({ check: 'unchecked', comment: '', photoAssetIds: [] });
	});
});
