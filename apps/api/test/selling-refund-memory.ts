import { BadRequestException } from '@nestjs/common';
import type { CreditNote, Order, OrderPayment, RefundVoucher } from '@saha-textile/contracts';
import { type MoneyNote, orderMoney } from '@saha-textile/core-domain';

import { accountsRefusal } from '../src/ledger/accounts-refusal';

/**
 * The order side of a refund, in memory, for the refund voucher tests: one order, its payments with their caps and its
 * refund vouchers. The figures are the real order money rule's (`orderMoney`) over what these stores hold, and each step
 * calls back inside "its transaction", as AdminOrdersService does, so a test's amounts are the ones the rule gives.
 */

type Row = Record<string, unknown>;
type Within = (context: never, order: Order, heldINR: number) => Promise<Partial<Order> | void | undefined>;

const paise = (inr: number): number => Math.round(inr * 100);
const round2 = (inr: number): number => paise(inr) / 100;
const context = {} as never;

export class RefundMemory {
	readonly vouchers: RefundVoucher[] = [];
	/** Credit notes the order money rule counts (a test's own notes, and what a step made). */
	readonly notes: MoneyNote[] = [];
	/** The order's credit notes as they stand, with what their refunds claimed of each payment. */
	readonly creditNotes: CreditNote[] = [];
	/** Each payment as a refund left it, in order. */
	readonly settled: OrderPayment[] = [];
	/** The order steps asked for, with their arguments up to the callback. */
	readonly steps: { step: string; args: unknown[]; extra?: unknown }[] = [];
	/** Every time the order was told its money moved. */
	readonly moved: unknown[][] = [];
	order: Order;
	/** What the order gives back once pieces are cancelled, when a test sets it (null: nothing); else what they cost. */
	aheadINR: number | null | undefined;
	/** The voucher's save finds a copy someone else saved. */
	staleSave = false;
	/** A fault of the store when a voucher is saved. */
	saveFails: Error | null = null;

	constructor(
		order: Row,
		readonly payments: OrderPayment[],
	) {
		this.order = { status: 'processing', revision: 4, ...order } as unknown as Order;
		if (this.order.lines && !order['balance']) this.deliver(0);
	}

	private received(): number {
		return this.payments
			.filter((payment) => ['received', 'partRefunded', 'refunded'].includes(payment.state))
			.reduce((sum, payment) => sum + payment.amountINR, 0);
	}

	private goneINR(): number {
		return this.vouchers.reduce((sum, voucher) => sum + voucher.amountINR + voucher.chargeINR, 0);
	}

	/** Sets the delivery charge so that the order holds `aheadINR` more than it is worth. */
	private deliver(aheadINR: number): void {
		const goods = this.order.lines.reduce((sum, line) => sum + line.lineTotalINR - (line.couponINR ?? 0), 0);
		const shippingINR = Math.max(0, round2(this.received() - this.goneINR() - goods - aheadINR));
		this.order = { ...this.order, balance: { shippingINR, couponINR: this.couponINR() } as Order['balance'] };
	}

	private couponINR(): number {
		return round2(this.order.lines.reduce((sum, line) => sum + (line.couponINR ?? 0), 0));
	}

	readonly moneyOf = async (order: Order) => ({
		money: orderMoney({
			cancelled: order.status === 'cancelled',
			lines: order.lines ?? [],
			couponINR: order.balance?.couponINR ?? 0,
			shippingINR: order.balance?.shippingINR ?? 0,
			payments: this.payments,
			refundVouchers: this.vouchers,
			creditNotes: this.notes,
		}),
		payments: this.payments,
		vouchers: this.vouchers,
		creditNotes: this.creditNotes,
	});

	/** A step in its transaction: a callback that throws leaves the order, the vouchers and the caps as they were. */
	private async inside(work: () => Promise<void>): Promise<void> {
		const kept = {
			order: this.order,
			vouchers: [...this.vouchers],
			payments: this.payments.map((payment) => ({ ...payment })),
			notes: [...this.notes],
		};
		try {
			await work();
		} catch (error) {
			this.order = kept.order;
			this.vouchers.splice(0, Infinity, ...kept.vouchers);
			this.payments.splice(0, Infinity, ...kept.payments);
			this.notes.splice(0, Infinity, ...kept.notes);
			throw error;
		}
	}

	private apply(change: Partial<Order> | void | undefined): void {
		this.order = { ...this.order, ...(change ?? {}), revision: this.order.revision + 1 };
	}

	readonly adminOrders = {
		moneyOf: this.moneyOf,
		moneyMoved: async (...args: unknown[]): Promise<void> => void this.moved.push(args),
		changeStatus: async (...args: unknown[]): Promise<void> => {
			await this.inside(async () => {
				const cancelled = { ...this.order, status: 'cancelled' as const };
				await (args[5] as Within | undefined)?.(context, cancelled, 0);
				this.order = cancelled;
				this.apply(undefined);
			});
			this.steps.push({ step: 'changeStatus', args: args.slice(0, 5), extra: args[6] });
		},
		cancelWaiting: async (...args: unknown[]): Promise<void> => {
			const write = args[1] as { pieces: readonly { lineId: string; quantity: number }[] };
			await this.inside(async () => {
				const before = this.order;
				const lines = before.lines.flatMap((line) => {
					const gone = write.pieces.find((piece) => piece.lineId === line.lineId)?.quantity ?? 0;
					const share = (inr: number) => round2((inr * (line.quantity - gone)) / line.quantity);
					return line.quantity > gone
						? [
								{
									...line,
									quantity: line.quantity - gone,
									lineTotalINR: share(line.lineTotalINR),
									...(line.couponINR ? { couponINR: share(line.couponINR) } : {}),
								},
							]
						: [];
				});
				this.order = { ...before, lines };
				if (this.aheadINR !== undefined) this.deliver(this.aheadINR ?? 0);
				else
					this.order = {
						...this.order,
						balance: { ...before.balance, couponINR: this.couponINR() } as Order['balance'],
					};
				this.apply(await (args[4] as Within)(context, this.order, 0));
			});
			this.steps.push({ step: 'cancelWaiting', args: args.slice(0, 4) });
		},
		giveHeldBack: async (...args: unknown[]): Promise<void> => {
			await this.inside(async () => {
				const { heldINR } = (await this.moneyOf(this.order)).money;
				if (heldINR <= 0) throw new BadRequestException(accountsRefusal('money_left_none'));
				this.apply(await (args[4] as Within)(context, this.order, heldINR));
			});
			this.steps.push({ step: 'giveHeldBack', args: args.slice(0, 4) });
		},
	};

	private payment(id: string): OrderPayment | undefined {
		return this.payments.find((payment) => payment.id === id);
	}

	private put(payment: OrderPayment): OrderPayment {
		const at = this.payments.findIndex((row) => row.id === payment.id);
		if (at >= 0) this.payments[at] = payment;
		return payment;
	}

	readonly paymentStore = {
		listByOrder: async () => this.payments,
		findById: async (id: string) => this.payment(id) ?? null,
		save: async (payment: OrderPayment) => this.put(payment),
		/** The database's cap: a refund takes its part of the payment only while that much is left on it. */
		claimRefund: async (id: string, take: number): Promise<boolean> => {
			const payment = this.payment(id);
			if (!payment || !Number.isInteger(take) || take <= 0) return false;
			const claimed = paise(payment.refundClaimedINR ?? payment.refundedINR ?? 0) + take;
			if (claimed > paise(payment.amountINR)) return false;
			this.put({ ...payment, refundClaimedINR: claimed / 100 });
			return true;
		},
		settleRefund: async (id: string, back: number): Promise<OrderPayment> => {
			const payment = this.payment(id) as OrderPayment;
			const gone = Math.min(paise(payment.amountINR), paise(payment.refundedINR ?? 0) + back);
			const next: OrderPayment = {
				...payment,
				refundedINR: gone / 100,
				state: gone >= paise(payment.amountINR) ? 'refunded' : payment.state,
			};
			this.settled.push(next);
			return this.put(next);
		},
	};

	readonly voucherStore = {
		insert: async (voucher: RefundVoucher) => {
			if (this.vouchers.some((v) => v.paymentId === voucher.paymentId && v.eventKey === voucher.eventKey))
				throw new Error('duplicate_refund_voucher');
			this.vouchers.push(voucher);
		},
		findByEvent: async (paymentId: string, eventKey: string) =>
			this.vouchers.find((v) => v.paymentId === paymentId && v.eventKey === eventKey) ?? null,
		get: async (id: string) => this.vouchers.find((v) => v.id === id) ?? null,
		listForOrder: async () => [...this.vouchers],
		list: async () => ({ items: this.vouchers, total: this.vouchers.length }),
		save: async (voucher: RefundVoucher, expected: string) => {
			const at = this.vouchers.findIndex((v) => v.id === voucher.id);
			if (this.saveFails) throw this.saveFails;
			if (this.staleSave || this.vouchers[at]?.updatedAt !== expected) throw new Error('refund_voucher_changed');
			this.vouchers[at] = voucher;
		},
	};
}

/** What the gateway's refund list answers when a test asks it: a refund's state there, none, or no answer. */
export type Listed = 'completed' | 'review' | 'failed' | 'none' | 'throw';

/** An INR gateway: it answers each refund as told, and lists what it holds for `fetchRefunds`. */
export function refundGateway(told: {
	answer?: 'accepted' | 'duplicate' | 'refused' | 'throw';
	listed?: Listed;
	refusal?: string;
}) {
	const asked: { gatewayReference: string; refundReference: string; amountMinor: number; currency: string }[] = [];
	const read: string[] = [];
	return {
		asked,
		read,
		port: {
			gateway: 'ccavenue',
			refundPayment: async (input: (typeof asked)[number]) => {
				asked.push(input);
				if (told.answer === 'throw') throw new Error('timeout');
				return {
					outcome: told.answer ?? 'accepted',
					refundReference: input.refundReference,
					refusalReason: told.answer === 'refused' ? (told.refusal ?? 'E31') : null,
				};
			},
			fetchRefunds: async (reference: string) => {
				read.push(reference);
				if (told.listed === 'throw') throw new Error('timeout');
				return told.listed === 'none' || !told.listed
					? []
					: asked.map(({ refundReference, amountMinor }) => ({
							refundReference,
							amountMinor,
							state: told.listed,
							auditRecord: {},
						}));
			},
		},
		told,
	};
}
