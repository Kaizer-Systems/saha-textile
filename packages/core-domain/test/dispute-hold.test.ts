import type { Order, PaymentDispute } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	allowedNextStatuses,
	canMoveTo,
	derivePaymentStatus,
	disputeHoldReason,
	disputeHoldsAfter,
	disputeMoney,
	disputeOwedINR,
	orderMoney,
	orderSummary,
	type StatusMachineOrder,
	type StatusMachineSettings,
} from '../src';

/** Audit A-46: a payment dispute or chargeback holds its order, and a lost one makes it not paid again. */
const AT = '2026-12-24T05:00:00.000Z';
const LATER = '2026-12-26T05:00:00.000Z';
const first = { id: 'pdp_1', caseId: 'PP-D-1' };
const second = { id: 'pdp_2', caseId: 'PP-D-2' };
const close = (over: Record<string, unknown>) =>
	({
		outcome: 'lost',
		on: '2026-12-24',
		backINR: 0,
		feeBackINR: 0,
		feeGstBackINR: 0,
		owedINR: 0,
		walletINR: 0,
		advanceINR: 0,
		creditNoteINR: 0,
		creditNoteId: null,
		receivableINR: 0,
		differenceINR: 0,
		voucherId: 'jv_1',
		note: '',
		at: AT,
		by: null,
		...over,
	}) as NonNullable<PaymentDispute['close']>;
const lost = (over: Record<string, unknown>, more: Partial<PaymentDispute> = {}) =>
	({ paymentId: 'pay_1', status: 'lost', close: close(over), recoveries: [], writeOff: null, ...more }) as Pick<
		PaymentDispute,
		'paymentId' | 'status' | 'close' | 'recoveries' | 'writeOff'
	>;

describe('the hold a payment dispute puts on its order', () => {
	it('starts with the draft or the case by hand, ends when won, let go or discarded, and starts again when lost', () => {
		const draft = disputeHoldsAfter(undefined, first, 'draft', AT);
		expect(draft).toEqual([{ disputeId: 'pdp_1', caseId: 'PP-D-1', state: 'open', since: AT }]);
		const both = disputeHoldsAfter(draft, second, 'recorded', LATER);
		expect(both.map((hold) => hold.disputeId)).toEqual(['pdp_1', 'pdp_2']);
		expect(disputeHoldsAfter(both, first, 'won', LATER).map((hold) => hold.disputeId)).toEqual(['pdp_2']);
		expect(disputeHoldsAfter(draft, first, 'letGo', LATER)).toEqual([]);
		expect(disputeHoldsAfter(both, second, 'discarded', LATER).map((hold) => hold.disputeId)).toEqual(['pdp_1']);
		// Lost keeps the day it began; one let go before is held again, since the order is not paid any more.
		expect(disputeHoldsAfter(draft, first, 'lost', LATER)).toEqual([
			{ disputeId: 'pdp_1', caseId: 'PP-D-1', state: 'lost', since: AT },
		]);
		expect(disputeHoldsAfter([], first, 'lost', LATER)).toEqual([
			{ disputeId: 'pdp_1', caseId: 'PP-D-1', state: 'lost', since: LATER },
		]);
	});

	it('says why: open whatever the order reads, lost only until it is paid again', () => {
		const order = (state: 'open' | 'lost' | null, paymentStatus: Order['paymentStatus']) => ({
			paymentStatus,
			...(state ? { disputeHolds: [{ disputeId: 'pdp_1', caseId: 'PP-D-1', state, since: AT }] } : {}),
		});
		expect(disputeHoldReason(order(null, 'unpaid'))).toBeNull();
		expect(disputeHoldReason(order('open', 'paid'))).toBe('disputeOpen');
		expect(disputeHoldReason(order('lost', 'unpaid'))).toBe('disputeLost');
		expect(disputeHoldReason(order('lost', 'part_paid'))).toBe('disputeLost');
		expect(disputeHoldReason(order('lost', 'request_sent'))).toBe('disputeLost');
		expect(disputeHoldReason(order('lost', 'pending_at_bank'))).toBe('disputeLost');
		expect(disputeHoldReason(order('lost', 'paid'))).toBeNull();
		// Paid once more after the case: the money the gateway took back still shows as refunded.
		expect(disputeHoldReason(order('lost', 'part_refunded'))).toBeNull();
	});

	it('stops Packed and Shipped, and nothing that has left already or a cancel', () => {
		const settings: StatusMachineSettings = {
			outForDeliveryOnlyFromCourier: true,
			eInvoiceRequired: false,
			eWayBillThresholdINR: null,
			courierConnected: false,
		};
		const at = (status: StatusMachineOrder['status']): StatusMachineOrder => ({
			status,
			buyerKind: 'person',
			invoiceAddressNeeded: false,
			lines: [{ madeToOrder: false }],
			placeable: true,
			hasEInvoice: false,
			hasEWayBill: false,
			goodsINR: 1_000,
			disputeHold: 'disputeOpen',
		});
		expect(canMoveTo(at('processing'), 'packed', settings)).toEqual({ allowed: false, reason: 'disputeOpen' });
		expect(canMoveTo(at('packed'), 'shipped', settings)).toEqual({ allowed: false, reason: 'disputeOpen' });
		expect(canMoveTo({ ...at('packed'), disputeHold: null }, 'shipped', settings)).toEqual({ allowed: true });
		expect(canMoveTo(at('placed'), 'processing', settings)).toEqual({ allowed: true });
		expect(canMoveTo(at('processing'), 'cancelled', settings)).toEqual({ allowed: true });
		expect(canMoveTo(at('shipped'), 'delivered', settings)).toEqual({ allowed: true });
		expect(
			allowedNextStatuses({ ...at('packed'), disputeHold: 'disputeLost' }, settings).find(
				(step) => step.to === 'shipped',
			),
		).toMatchObject({ allowed: false, reason: 'disputeLost' });
	});
});

describe('what a lost dispute leaves owing', () => {
	it('is the receivable, less what came back and what was written off with approval', () => {
		const recovery = { amountINR: 1_000.1 } as PaymentDispute['recoveries'][number];
		const writeOff = (approvedAt: string | null) =>
			({ amountINR: 3_000, approvedAt }) as PaymentDispute['writeOff'];
		expect(disputeOwedINR(lost({ receivableINR: 4_680 }))).toBe(4_680);
		expect(disputeOwedINR(lost({ receivableINR: 4_680 }, { recoveries: [recovery] }))).toBe(3_679.9);
		expect(disputeOwedINR(lost({ receivableINR: 4_680 }, { writeOff: writeOff(null) }))).toBe(4_680);
		expect(disputeOwedINR(lost({ receivableINR: 4_680 }, { writeOff: writeOff(AT) }))).toBe(1_680);
		expect(disputeOwedINR(lost({ receivableINR: 100 }, { writeOff: writeOff(AT) }))).toBe(0);
		expect(disputeOwedINR({ ...lost({ receivableINR: 100 }), status: 'open' })).toBe(0);
		expect(disputeOwedINR({ ...lost({}), close: null })).toBe(0);
	});

	it('makes the order not paid again, without asking the money twice', () => {
		const read = (dispute: ReturnType<typeof lost>) => {
			const money = orderMoney({
				cancelled: false,
				lines: [{ quantity: 1, lineTotalINR: 4_680 }],
				couponINR: 0,
				shippingINR: 0,
				payments: [{ id: 'pay_1', amountINR: 4_680, state: 'received' }],
				disputesLost: disputeMoney(dispute),
				owedOnDisputesINR: [disputeOwedINR(dispute)],
			});
			return {
				dueINR: money.dueINR,
				status: derivePaymentStatus({
					balance: orderSummary(money, false),
					cashOnDelivery: false,
					onAccount: false,
					activeRequest: false,
					pendingAtBank: false,
					disputeOwedINR: money.disputeOwedINR,
				}),
			};
		};
		// Not invoiced: the payment itself was taken back, and the order asks for it again.
		expect(read(lost({ advanceINR: 4_680 }))).toEqual({ dueINR: 4_680, status: 'unpaid' });
		// Invoiced: the case holds the debt, so the order's due stays nought and only its status says it.
		expect(read(lost({ receivableINR: 4_680 }))).toEqual({ dueINR: 0, status: 'unpaid' });
		expect(read(lost({ receivableINR: 1_000 }))).toEqual({ dueINR: 0, status: 'part_paid' });
		const back = { amountINR: 4_680 } as PaymentDispute['recoveries'][number];
		expect(read(lost({ receivableINR: 4_680 }, { recoveries: [back] }))).toEqual({ dueINR: 0, status: 'paid' });
	});
});
