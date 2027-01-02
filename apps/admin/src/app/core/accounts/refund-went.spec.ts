import { CreditNoteRefund } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { refundWent } from './refund-went';

describe('how a credit note’s refund went out', () => {
	const toWallet = CreditNoteRefund.parse({
		status: 'paid',
		method: 'wallet',
		paidAt: '2026-12-20T08:30:00.000Z',
		reference: 'WCNcn2',
		voucherId: 'jv_70',
	});

	it('says the way, day, reference and entry it was paid by', () => {
		expect(refundWent(toWallet)).toEqual({
			way: 'wallet',
			day: '2026-12-20T08:30:00.000Z',
			reference: 'WCNcn2',
			voucherId: 'jv_70',
		});
	});

	it('says PayPal once its wallet money was refunded there', () => {
		const paidInPaypal = {
			recordId: 'ppr_1',
			transactionId: '8AB12345CD678901E',
			voucherId: 'jv_81',
			amountINR: 2_500,
			on: '2026-12-22',
		};
		expect(refundWent({ ...toWallet, paidInPaypal })).toEqual({
			way: 'paypal',
			day: '2026-12-22',
			reference: '8AB12345CD678901E',
			voucherId: 'jv_81',
		});
	});

	it('reads a refund with nothing said of it as a bank transfer with no reference', () => {
		const nothing = { way: 'bank_transfer', day: null, reference: '—', voucherId: null };
		expect([refundWent(undefined), refundWent(CreditNoteRefund.parse({ status: 'paid' }))]).toEqual([
			nothing,
			nothing,
		]);
	});
});
