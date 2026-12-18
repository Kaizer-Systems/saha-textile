import { describe, expect, it } from 'vitest';

import { ENTRY_SOURCES, postedByDocument } from '../src/ledger/voucher-versions';

describe('editing posted entries (brief §4, E3)', () => {
	it('treats every source but a bank line as a document that changes its own entry', () => {
		expect(ENTRY_SOURCES).toEqual(['bankLine']);
		expect(postedByDocument({ source: null })).toBe(false);
		expect(postedByDocument({ source: { type: 'bankLine', id: 'bl_1', number: null } })).toBe(false);
		expect(postedByDocument({ source: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000014' } })).toBe(
			true,
		);
		expect(postedByDocument({ source: { type: 'yearClose', id: '2025-26', number: null } })).toBe(true);
	});
});
