import type { Order, OrderPayment, PaymentDispute, RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { accountMoney, accountMoneyRow, chargedToAccount } from '../src/orders/account-hold';

/** R1-02: what an order's money comes to on its business's account, whoever recorded it and whenever. */

type Payment = Parameters<typeof accountMoney>[0]['payments'][number];
type Voucher = Parameters<typeof accountMoney>[0]['vouchers'][number];
type Dispute = Parameters<typeof accountMoney>[0]['disputes'][number];

const order = (placedWith: Order['placedWith']): Pick<Order, 'orderNumber' | 'buyer' | 'placedWith'> => ({
	orderNumber: 'ST-1',
	placedWith,
	buyer: { kind: 'business', businessId: 'biz_1', name: 'Nila Traders' } as Order['buyer'],
});
const payment = (over: Partial<OrderPayment> = {}): Payment => ({
	id: 'pay_1',
	method: 'upi',
	state: 'received',
	amountINR: 10_000,
	receiptNumber: 'RC/1',
	...over,
});
const voucher = (over: Partial<RefundVoucher> = {}): Voucher => ({
	id: 'rv_1',
	number: 'RF/1',
	how: 'bank_transfer',
	status: 'refunded',
	amountINR: 4_000,
	chargeINR: 0,
	...over,
});
const dispute = (over: Partial<PaymentDispute> = {}): Dispute => ({
	id: 'dsp_1',
	caseId: 'PP-1',
	paymentId: 'pay_1',
	status: 'lost',
	close: { advanceINR: 3_000 } as PaymentDispute['close'],
	...over,
});
const rupees = (
	placedWith: Order['placedWith'],
	papers: { payments?: Payment[]; vouchers?: Voucher[]; disputes?: Dispute[] },
	accountOrders: string[] = [],
) =>
	accountMoney({
		order: order(placedWith),
		payments: papers.payments ?? [],
		vouchers: papers.vouchers ?? [],
		disputes: papers.disputes ?? [],
		accountOrders: new Set(accountOrders),
	}).map((row) => row.paise / 100);
const held = payment({ method: 'heldMoney', from: { orderId: 'ord_first', orderNumber: 'ST-0' } });

describe('a business’s account follows its orders’ money', () => {
	it.each([
		['typed in', payment(), -10_000, 0],
		['through our payment link', payment({ method: 'gateway' }), -10_000, 0],
		['from the wallet', payment({ method: 'wallet' }), -10_000, 0],
		['partly given back since', payment({ state: 'partRefunded' }), -10_000, 0],
		['given back whole since', payment({ state: 'refunded' }), -10_000, 0],
		['still on its way', payment({ state: 'pending' }), 0, 0],
		['failed', payment({ state: 'failed' }), 0, 0],
		['bounced or entered wrongly', payment({ state: 'void' }), 0, 0],
		['a share of the business’s own receipt', payment({ method: 'onAccount' }), 0, 10_000],
		['a refund set off', payment({ method: 'setOff' }), 0, 10_000],
	])('a payment %s', (_name, paid, onAccount, otherwise) => {
		expect(rupees('onAccount', { payments: [paid] })).toEqual([onAccount]);
		expect(rupees('manual', { payments: [paid] })).toEqual([otherwise]);
	});

	it('held money counts by where it was held', () => {
		expect(rupees('onAccount', { payments: [held] })).toEqual([-10_000]);
		expect(rupees('onAccount', { payments: [held] }, ['ord_first'])).toEqual([0]);
		expect(rupees('manual', { payments: [held] })).toEqual([0]);
		expect(rupees('manual', { payments: [held] }, ['ord_first'])).toEqual([10_000]);
	});

	it('a refund voucher comes on again once its money has gone, and a set-off stays on the account', () => {
		for (const [paper, onAccount, otherwise] of [
			[voucher(), 4_000, 0],
			[voucher({ chargeINR: 240 }), 4_240, 0],
			[voucher({ status: 'to_send' }), 0, 0],
			[voucher({ status: 'waiting_for_gateway' }), 0, 0],
			[voucher({ status: 'failed' }), 0, 0],
			[voucher({ how: 'set_off', status: 'kept' }), 0, -4_000],
		] as const) {
			expect(rupees('onAccount', { vouchers: [paper] })).toEqual([onAccount]);
			expect(rupees('manual', { vouchers: [paper] })).toEqual([otherwise]);
		}
	});

	it('a lost dispute comes on again by what the gateway took; one still open does not', () => {
		expect(rupees('onAccount', { disputes: [dispute()] })).toEqual([3_000]);
		expect(rupees('manual', { disputes: [dispute()] })).toEqual([0]);
		expect(rupees('onAccount', { disputes: [dispute({ status: 'open', close: null })] })).toEqual([0]);
	});

	it('only an order of a business placed on account is charged to it', () => {
		expect(chargedToAccount(order('onAccount'))).toBe(true);
		expect(chargedToAccount(order('manual'))).toBe(false);
		expect(chargedToAccount({ placedWith: 'onAccount' })).toBe(false);
		expect(
			chargedToAccount({
				placedWith: 'onAccount',
				buyer: { kind: 'person', customerId: 'cus_1', name: 'A' } as Order['buyer'],
			}),
		).toBe(false);
	});

	it('writes only the difference, named by what happened, with an id made from the paper', () => {
		const [paid] = accountMoney({
			order: order('onAccount'),
			payments: [payment()],
			vouchers: [],
			disputes: [],
			accountOrders: new Set(),
		});
		if (!paid) throw new Error('the payment has its row');
		expect(accountMoneyRow(paid, [])).toEqual({
			id: 'led_money_pay_1_0',
			kind: 'receipt',
			amountINR: -10_000,
			documentType: 'payment',
			documentId: 'pay_1',
			documentNumber: 'RC/1',
			note: 'Order ST-1',
		});
		expect(accountMoneyRow(paid, [{ amountINR: -10_000 }])).toBeNull();
		const off = (takenBack: 'bounced' | 'entered_wrongly' | null) =>
			accountMoneyRow({ ...paid, paise: 0, takenBack }, [{ amountINR: -10_000 }]);
		expect(off('bounced')).toMatchObject({ id: 'led_money_pay_1_1', kind: 'receiptBounced', amountINR: 10_000 });
		expect(off('entered_wrongly')).toMatchObject({ kind: 'receiptReversed', amountINR: 10_000 });
		expect(off(null)).toMatchObject({ kind: 'refund', amountINR: 10_000 });
	});
});
