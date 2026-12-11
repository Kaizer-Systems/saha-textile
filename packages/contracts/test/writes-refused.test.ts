import { describe, expect, it } from 'vitest';

import { BillParcelsReason } from '../src/delivery-bills';
import { GstMonthQuery } from '../src/gst-returns';
import { TdsOnPayment } from '../src/purchasing';
import { TdsChallanWrite } from '../src/tds';

/**
 * What four writes refuse, in the words the screens show: a parcel row put down to "other" without a note, GST
 * months asked backwards, and TDS worked on nothing or a challan paying nothing.
 */

type Parsed = { success: true } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
const said = (result: Parsed) =>
	result.success ? 'ok' : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);

describe('a delivery partner bill row that matches no parcel (Q4 A)', () => {
	const row = { trackingNumber: 'SR12345678', version: 3 };

	it('needs a note when its reason is "other"', () => {
		expect([
			said(BillParcelsReason.safeParse({ ...row, reason: 'other', note: null })),
			said(BillParcelsReason.safeParse({ ...row, reason: 'other' })),
			said(BillParcelsReason.safeParse({ ...row, reason: 'other', note: '' })),
		]).toEqual([
			['note: parcel_reason_note_needed'],
			['note: parcel_reason_note_needed'],
			['note: parcel_reason_note_needed'],
		]);
	});

	it('takes "other" with a note, any other reason without one, and no reason at all', () => {
		expect([
			said(BillParcelsReason.safeParse({ ...row, reason: 'other', note: 'Billed twice for one pickup' })),
			said(BillParcelsReason.safeParse({ ...row, reason: 'weight_difference' })),
			said(BillParcelsReason.safeParse({ ...row, reason: null })),
		]).toEqual(['ok', 'ok', 'ok']);
	});
});

describe('GST by month for a GSTIN (B11)', () => {
	const ask = (from: string, to: string) => said(GstMonthQuery.safeParse({ gstRegistrationId: 'gst_wb', from, to }));

	it('reads forwards, or one month', () => {
		expect([ask('2026-04', '2026-11'), ask('2026-11', '2026-11'), ask('2025-12', '2026-01')]).toEqual([
			'ok',
			'ok',
			'ok',
		]);
	});

	it('refuses months asked backwards', () => {
		expect([ask('2026-11', '2026-04'), ask('2026-01', '2025-12')]).toEqual([
			[': months_backwards'],
			[': months_backwards'],
		]);
	});
});

describe('TDS on a payment (B2)', () => {
	it('is worked on more than nothing', () => {
		expect([
			said(TdsOnPayment.safeParse({ key: '194C', baseINR: 25_000 })),
			said(TdsOnPayment.safeParse({ key: '194C', baseINR: 0.01 })),
			said(TdsOnPayment.safeParse({ key: '194C', baseINR: 0 })),
		]).toEqual(['ok', 'ok', ['baseINR: tds_base_positive']]);
	});
});

describe('a TDS challan (B3)', () => {
	const challan = {
		month: '2026-11',
		code: '194C',
		paidOn: '2026-12-07',
		cin: '0510308 07122026 00042',
		paidFromLedgerId: 'led_hdfc',
	};

	it('pays more than nothing', () => {
		expect([
			said(TdsChallanWrite.safeParse({ ...challan, amountINR: 1_250 })),
			said(TdsChallanWrite.safeParse({ ...challan, amountINR: 0 })),
		]).toEqual(['ok', ['amountINR: amount_positive']]);
	});

	it('takes only a real month, and interest paid on it when given (audit 2 DT-05; F-19)', () => {
		const paying = { ...challan, amountINR: 1_250 };
		expect([
			said(TdsChallanWrite.safeParse({ ...paying, month: '2027-99' })),
			said(TdsChallanWrite.safeParse({ ...paying, month: '2027-13' })),
			TdsChallanWrite.safeParse({ ...paying, interestINR: -1 }).success,
		]).toEqual([['month: month_shape'], ['month: month_shape'], false]);
		expect(TdsChallanWrite.parse({ ...paying, interestINR: 30 }).interestINR).toBe(30);
		expect(TdsChallanWrite.parse(paying)).not.toHaveProperty('interestINR');
	});
});
