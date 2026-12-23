import { describe, expect, it } from 'vitest';

import { DebitNote, ExtraChargeDebitNoteWrite } from '../src/returns';

/** Orders Q1 case B (30 Nov): a debit note undoes a credit note, or bills an extra charge on an earlier invoice. */

const base = {
	id: 'dn_1',
	number: 'DN/26-27/000001',
	date: '2026-12-02',
	gstRegistrationId: 'gst_wb',
	gstin: '19ABCPS1234K1ZJ',
	locationId: 'loc_1',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000001',
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000010',
	buyer: { name: 'Asha Roy', stateCode: '19' },
	placeOfSupply: '19',
	interState: false,
	reason: 'Extra delivery for parcel 2',
	lines: [
		{
			lineId: 'delivery',
			sku: '',
			title: 'Delivery charge',
			hsn: '996812',
			quantity: 1,
			unitPriceINR: 150,
			ratePercent: 5,
			taxableINR: 142.86,
			cgstINR: 3.57,
			sgstINR: 3.57,
			totalINR: 150,
			delivery: true,
		},
	],
	taxableINR: 142.86,
	cgstINR: 3.57,
	sgstINR: 3.57,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 150,
	createdAt: '2026-12-02T06:00:00.000Z',
};

describe('debit note kinds', () => {
	it('reads a saved note as undoing a credit note, which must name it', () => {
		const undo = DebitNote.parse({ ...base, creditNoteId: 'cn_1', creditNoteNumber: 'CN/26-27/000001' });
		expect([undo.kind, undo.shipmentId]).toEqual(['undoes_credit_note', null]);
		const missing = DebitNote.safeParse({ ...base, creditNoteId: null, creditNoteNumber: null });
		expect(missing.success).toBe(false);
		expect(missing.error?.issues[0]?.message).toBe('debit_note_needs_credit_note');
		expect(DebitNote.safeParse({ ...base, creditNoteId: 'cn_1', creditNoteNumber: null }).success).toBe(false);
	});

	it('takes an extra charge with no credit note, against its parcel', () => {
		const extra = DebitNote.parse({
			...base,
			kind: 'extra_charge',
			creditNoteId: null,
			creditNoteNumber: null,
			shipmentId: 'shp_1',
		});
		expect([extra.kind, extra.creditNoteId, extra.shipmentId]).toEqual(['extra_charge', null, 'shp_1']);
	});

	it('asks an extra charge for a positive amount, a rate up to 40% and a reason', () => {
		const write = { orderId: 'ord_1', invoiceId: 'ti_1', shipmentId: 'shp_1', amountINR: 150, ratePercent: 5 };
		expect(ExtraChargeDebitNoteWrite.parse({ ...write, reason: '  Extra delivery  ' }).reason).toBe(
			'Extra delivery',
		);
		expect(ExtraChargeDebitNoteWrite.safeParse({ ...write, amountINR: 0, reason: 'Extra delivery' }).success).toBe(
			false,
		);
		expect(
			ExtraChargeDebitNoteWrite.safeParse({ ...write, ratePercent: 41, reason: 'Extra delivery' }).success,
		).toBe(false);
		expect(ExtraChargeDebitNoteWrite.safeParse({ ...write, reason: 'no' }).success).toBe(false);
	});
});
