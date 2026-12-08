import { describe, expect, it } from 'vitest';

import { BusinessReceiptWrite } from '../src/business';
import { CounterPaymentWrite } from '../src/counter';
import { ManualPaymentWrite, OrderPayment } from '../src/order-payment';
import {
	KINDS_NEEDING_A_BANK,
	PAYMENT_CHARGE_WAYS,
	PaymentChoicesQuery,
	PaymentMethodBankWrite,
	PaymentMethodEdit,
	PaymentMethodNode,
	PaymentMethodPick,
	PaymentMethodWrite,
} from '../src/payment-methods';

/** Brief 26 revision 9: payment methods set up as rows, and what a payment keeps of them (30 Nov). */

const AT = '2026-11-30T06:00:00.000Z';

describe('a payment method row', () => {
	it('fills what a new row leaves out, and keeps a method’s two names', () => {
		const node = PaymentMethodNode.parse({
			id: 'pm_card',
			parentId: null,
			kind: 'card',
			name: { en: ' Card ', bn: 'কার্ড' },
			order: 2,
			on: true,
			createdAt: AT,
			updatedAt: AT,
		});
		expect(node).toMatchObject({
			name: { en: 'Card', bn: 'কার্ড' },
			systemKey: null,
			takenAt: null,
			usedAt: null,
			paysInto: [],
			charges: null,
			gateway: null,
			used: false,
			version: 0,
		});
		expect(PaymentMethodNode.parse({ ...node, name: { en: 'Plutus 2' } }).name.bn).toBe('');
	});

	it('keeps its banks oldest first', () => {
		const base = {
			id: 'pm_1',
			parentId: null,
			kind: 'upi',
			name: { en: 'UPI' },
			order: 0,
			on: true,
			createdAt: AT,
			updatedAt: AT,
		};
		const ok = [
			{ bankAccountId: 'b1', from: '2026-11-01' },
			{ bankAccountId: 'b2', from: '2026-12-01' },
		];
		expect(PaymentMethodNode.safeParse({ ...base, paysInto: ok }).success).toBe(true);
		const wrong = PaymentMethodNode.safeParse({ ...base, paysInto: [...ok].reverse() });
		expect(wrong.error?.issues[0]?.message).toBe('pay_bank_dates_order');
	});

	it('takes Add, Save and a bank from a day', () => {
		const write = PaymentMethodWrite.parse({
			parentId: 'pm_pine',
			kind: 'card',
			name: { en: 'Plutus 3' },
			terminalId: '8814',
		});
		expect(write).toMatchObject({ on: true, firstBank: null, charges: null, terminalId: '8814' });
		expect(PaymentMethodEdit.safeParse({ ...write }).success).toBe(false);
		expect(PaymentMethodEdit.parse({ ...write, version: 3 }).version).toBe(3);
		expect(PaymentMethodBankWrite.safeParse({ bankAccountId: 'b1', from: '30-11-2026', version: 0 }).success).toBe(
			false,
		);
		expect(PaymentMethodBankWrite.parse({ bankAccountId: 'b1', from: '2026-11-30', version: 0 }).from).toBe(
			'2026-11-30',
		);
	});

	it('lists the kinds needing a bank and the ways of paying charged', () => {
		expect(KINDS_NEEDING_A_BANK).toEqual(['upi', 'card', 'cashOnDelivery', 'gateway']);
		expect(PAYMENT_CHARGE_WAYS).toContain('collection');
		expect(PaymentChoicesQuery.parse({ screen: 'counter' })).toEqual({ screen: 'counter' });
		expect(PaymentMethodPick.parse({})).toEqual({ methodId: null, instrumentId: null });
	});
});

describe('what a payment keeps of its method', () => {
	it('reads older payments without one, and takes the row, the instrument and the printed name', () => {
		const payment = {
			id: 'pay_1',
			orderId: 'ord_1',
			method: 'card',
			state: 'received',
			amountINR: 3000,
			currency: 'INR',
			amount: 3000,
			reference: '662104',
			receivedOn: '2026-11-30',
			recordedBy: 'adm_1',
			recordedAt: AT,
		};
		expect(OrderPayment.parse(payment).methodId).toBeUndefined();
		expect(
			OrderPayment.parse({
				...payment,
				methodId: 'pm_card',
				instrumentId: 'pm_plutus2',
				methodName: { en: 'Card', bn: 'কার্ড' },
			}),
		).toMatchObject({ methodId: 'pm_card', instrumentId: 'pm_plutus2', methodName: { en: 'Card', bn: 'কার্ড' } });
	});

	it('lets Record payment, the counter and a business receipt take a card machine’s payment', () => {
		const manual = ManualPaymentWrite.parse({
			method: 'card',
			amountINR: 3000,
			reference: '662104',
			receivedOn: '2026-11-30',
			methodId: 'pm_card',
			instrumentId: 'pm_plutus2',
			revision: 4,
		});
		expect([manual.method, manual.instrumentId]).toEqual(['card', 'pm_plutus2']);
		expect(
			CounterPaymentWrite.parse({ method: 'card', amountINR: 3000, instrumentId: 'pm_plutus2' }).instrumentId,
		).toBe('pm_plutus2');
		expect(
			BusinessReceiptWrite.parse({
				method: 'card',
				amountINR: 3000,
				reference: '662104',
				receivedOn: '2026-11-30',
			}).method,
		).toBe('card');
	});
});
