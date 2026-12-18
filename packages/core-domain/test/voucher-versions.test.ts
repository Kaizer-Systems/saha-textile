import { describe, expect, it } from 'vitest';

import {
	ENTRY_SOURCES,
	bankMatchKept,
	editRefusal,
	netOn,
	postedByDocument,
	versionDiffs,
} from '../src/ledger/voucher-versions';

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

const line = (ledgerId: string, debitPaise: number, creditPaise: number, patch: Record<string, unknown> = {}) => ({
	ledgerId,
	locationId: 'loc_kol',
	gstRegistrationId: null,
	debitPaise,
	creditPaise,
	narration: '',
	...patch,
});
const v1 = {
	source: null,
	kind: 'payment' as const,
	date: '2026-12-18',
	narration: '',
	reverseOn: null,
	attachments: [{ assetId: 'a1', name: 'bill.pdf' }],
	reversalOfId: null,
	reversedById: null,
	supersededById: null,
	version: 1,
	lines: [line('led_bank_charges', 424, 0), line('led_hdfc', 0, 424)],
};

describe('editing a posted entry into its next version (E1, E1b)', () => {
	it('refuses a document’s entry, reversals and system entries, a replaced or older version, and a reversed one', () => {
		expect(editRefusal(v1, 1)).toBeNull();
		expect(editRefusal({ ...v1, source: { type: 'bankLine', id: 'bl_1', number: null } }, 1)).toBeNull();
		expect(editRefusal({ ...v1, source: { type: 'refundVoucher', id: 'rf_1', number: null } }, 1)).toBe(
			'voucher_posted_by_document',
		);
		expect(editRefusal({ ...v1, reversalOfId: 'jv_0' }, 1)).toBe('voucher_not_editable');
		expect(editRefusal({ ...v1, kind: 'opening' }, 1)).toBe('voucher_not_editable');
		expect(editRefusal({ ...v1, kind: 'document' }, 1)).toBe('voucher_not_editable');
		expect(editRefusal({ ...v1, supersededById: 'jv_2', reversedById: 'jv_r' }, 1)).toBe('voucher_changed');
		expect(editRefusal({ ...v1, version: 2 }, 1)).toBe('voucher_changed');
		expect(editRefusal({ ...v1, reversedById: 'jv_r' }, 1)).toBe('voucher_problem:already_reversed');
	});

	it('lists exactly what changed, field by field and line by line', () => {
		expect(versionDiffs(v1, v1)).toEqual([]);
		const next = {
			...v1,
			kind: 'journal' as const,
			date: '2026-12-19',
			narration: 'SMS fee',
			reverseOn: '2027-01-01',
			attachments: [],
			lines: [
				line('led_sms', 424, 0, { narration: 'December' }),
				line('led_hdfc', 0, 500, { locationId: 'loc_salt' }),
				line('led_cgst', 76, 0),
			],
		};
		expect(versionDiffs(v1, next)).toEqual([
			{ field: 'kind', before: 'payment', after: 'journal' },
			{ field: 'date', before: '2026-12-18', after: '2026-12-19' },
			{ field: 'narration', before: '', after: 'SMS fee' },
			{ field: 'reverseOn', before: null, after: '2027-01-01' },
			{ field: 'attachments', before: 'bill.pdf', after: '' },
			{ field: 'line:1:ledgerId', before: 'led_bank_charges', after: 'led_sms' },
			{ field: 'line:1:narration', before: '', after: 'December' },
			{ field: 'line:2:locationId', before: 'loc_kol', after: 'loc_salt' },
			{ field: 'line:2:creditPaise', before: 424, after: 500 },
			{
				field: 'line:3',
				after: { ledgerId: 'led_cgst', locationId: 'loc_kol', debitPaise: 76, creditPaise: 0 },
			},
		]);
		expect(versionDiffs(next, { ...next, lines: next.lines.slice(0, 2) })).toEqual([
			{
				field: 'line:3',
				before: { ledgerId: 'led_cgst', locationId: 'loc_kol', debitPaise: 76, creditPaise: 0 },
			},
		]);
	});

	it('keeps a bank line matched while the same money moves on that bank, and releases it otherwise', () => {
		expect(netOn(v1.lines, 'led_hdfc')).toBe(-424);
		expect(netOn(v1.lines, 'led_other')).toBe(0);
		const sameMoney = { lines: [line('led_sms', 424, 0), line('led_hdfc', 0, 424)] };
		expect(bankMatchKept(v1, sameMoney, 'led_hdfc')).toBe(true);
		expect(bankMatchKept(v1, { lines: [line('led_sms', 500, 0), line('led_hdfc', 0, 500)] }, 'led_hdfc')).toBe(
			false,
		);
		expect(bankMatchKept(v1, { lines: [line('led_sms', 424, 0), line('led_sbi', 0, 424)] }, 'led_hdfc')).toBe(
			false,
		);
	});
});
