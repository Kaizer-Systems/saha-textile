import { ConflictException } from '@nestjs/common';
import { Order, type OrderPayment, type PaymentAttempt, type PaymentRequest } from '@saha-textile/contracts';
import { refundEvent, type PaymentAttemptAnswer, type PaymentReport } from '@saha-textile/core-domain';

import { spendCouponUses } from '../src/admin-orders/coupon-uses';
import { codedRefusal } from '../src/common/coded-refusal';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';

/** The shop payments service over in-memory stores (shared by its tests). */

/** What the store does with a gateway's answer: its own fields alone, while the attempt may still make that move. */
export const answeredIn = (attempts: Map<string, PaymentAttempt>) => ({
	answered: async (id: string, from: readonly PaymentAttempt['state'][], answer: PaymentAttemptAnswer) => {
		const stored = attempts.get(id);
		if (!stored || !from.includes(stored.state)) return null;
		const next: PaymentAttempt = { ...stored, ...answer, checks: stored.checks + 1 };
		attempts.set(id, next);
		return next;
	},
	refundAnswered: async (id: string, outcome: NonNullable<PaymentAttempt['refund']>['outcome']) => {
		const stored = attempts.get(id) as PaymentAttempt;
		const next: PaymentAttempt = { ...stored, refund: stored.refund && { ...stored.refund, outcome } };
		attempts.set(id, next);
		return next;
	},
});

/** What `OrderStock` says when too few pieces of an item are free. */
export const outOfStock = (sku: string) =>
	new ConflictException(codedRefusal('out_of_stock', `Not enough free stock for ${sku}`, 'lines', { sku }));

export function makeOrder(
	over: { billingCountry?: string; currency?: string; held?: boolean; holdUntil?: string | null } = {},
) {
	const country = over.billingCountry ?? 'IN';
	const held = over.held ?? true;
	return Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		userId: 'cus_1',
		currency: over.currency ?? 'INR',
		locale: 'en',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				title: { en: 'Kanjivaram saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: 20_000,
				unitPricePaid: 20_000,
				lineTotalINR: 20_000,
				lineTotalPaid: 20_000,
				held,
			},
		],
		subtotalINR: 20_000,
		subtotalPaid: over.currency === 'USD' ? 240 : 20_000,
		totalINR: 20_000,
		totalPaid: over.currency === 'USD' ? 240 : 20_000,
		status: 'awaiting_payment',
		channel: 'shop',
		holdUntil: over.holdUntil === undefined ? '2026-11-20T10:15:00.000Z' : over.holdUntil,
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: {
			billing: {
				fullName: 'Ananya Das',
				line1: '1 Road',
				city: 'X',
				postalCode: '1',
				country,
				countryCode: country,
			},
			delivery: {
				fullName: 'Ananya Das',
				line1: '1 Road',
				city: 'X',
				postalCode: '1',
				country,
				countryCode: country,
			},
		},
		balance: {
			goodsINR: 20_000,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 20_000,
			paidINR: 0,
			dueINR: 20_000,
			paidAheadINR: 0,
		},
	});
}

export interface Options {
	order?: Order;
	status?: Partial<PaymentReport> | null;
	soldOut?: string[];
	verified?: boolean;
	/** The books posting service, passed last (Postings and Convert brief P1). */
	books?: unknown;
	/**
	 * The refund voucher service, passed after the books (accounts brief C, D6). Left out, vouchers are made and
	 * answered as the real service does for these steps; null for none wired; a function receives the built one.
	 */
	refundVouchers?: unknown;
	/** Replaces the gateways ({ inr, paypal }) built here; a function receives the built ones. */
	gateways?: (built: { inr: unknown; paypal: unknown }) => unknown;
	config?: unknown;
	/** What PayPal's invoice webhook finds among our payment requests. */
	request?: unknown;
	/** The payment links staff sent for the order: a test may add, end or drop one at any moment. */
	links?: Array<Pick<PaymentRequest, 'status'>>;
	/** Reading this order fails (a database blip). */
	failGet?: string;
	/** Saving an order fails (another save came first). */
	updateFails?: boolean;
	/** Free when checked, sold the moment the pieces are kept (a race), or keeping fails outright. */
	race?: 'soldOut' | 'error';
	/** Settling returns the order with no balance. */
	noBalanceAfter?: boolean;
	/** The shopper has no bag. */
	noCart?: boolean;
	/** Recording a coupon's use fails with this. */
	couponFails?: unknown;
	/** The order settings repository, passed last (how long a shop order may wait for payment). */
	orderSettings?: unknown;
	/** The customer wallet and the ledger service (owner, 29 Nov), passed after the order settings. */
	wallet?: unknown;
	ledger?: unknown;
	/** Runs when the pieces are checked before being kept again (to change the order meanwhile). */
	beforeKeep?: (orders: Map<string, Order>) => void;
	/** The currencies the shop sells (`GET /currency`): rupees alone while PayPal's keys are missing. */
	sold?: string[];
	/** How many times the payment's save meets an order someone else has just saved. */
	savedMeanwhile?: number;
	/** Runs as each transaction starts (a staff cancel landing between the order's read and the payment's save). */
	atTransaction?: (orders: Map<string, Order>, payments: OrderPayment[]) => void;
}

/** The refund vouchers built here, with what each one was asked for kept in `asked`. */
export const watchedVouchers =
	(asked: unknown[][]) =>
	(built: { automatic: (...args: never[]) => Promise<unknown> }): object => ({
		...built,
		automatic: (...args: never[]) => {
			asked.push(args);
			return built.automatic(...args);
		},
	});

export function harness(options: Options = {}) {
	const orders = new Map<string, Order>([['ord_1', options.order ?? makeOrder()]]);
	const attempts = new Map<string, PaymentAttempt>();
	const payments: OrderPayment[] = [];
	const calls = {
		reserve: 0,
		release: 0,
		refunds: [] as string[],
		uses: 0,
		usesGivenBack: 0,
		flags: [] as string[],
		// What the customer was told: status moves (order_confirmed) and the messages sent directly.
		told: [] as string[],
		waiting: [] as Record<string, unknown>[],
		checked: [] as unknown[],
		// What each settle wrote to the order's history (kind, messages, detail).
		entries: [] as Array<{ kind: string; messages?: unknown[]; detail?: Record<string, unknown> }>,
	};
	const cart = {
		id: 'cart_1',
		userId: 'cus_1',
		lines: [
			// The ordered line as the bag keeps it: the order's line carries this bag line's id (`lineId`).
			{ id: 'l1', productId: 'p1', variationId: null },
			{ id: 'c2', productId: 'p9', variationId: null },
		],
	};
	let savedMeanwhile = options.savedMeanwhile ?? 0;
	let status: Partial<PaymentReport> | null = options.status === undefined ? { state: 'captured' } : options.status;

	// The after-placing steps' mark (MC-12): set once per order.
	const placedEffects = new Set<string>();
	const orderRepo = {
		markPlacedEffects: async (id: string) => {
			if (placedEffects.has(id)) return false;
			placedEffects.add(id);
			return true;
		},
		findById: async (id: string) => orders.get(id) ?? null,
		update: async (order: Order, revision: number) => {
			if (options.updateFails) throw new Error('stale');
			const current = orders.get(order.id);
			if (current && current.revision !== revision) throw new Error('stale');
			const saved = { ...order, revision: revision + 1 };
			orders.set(order.id, saved);
			if (order.paymentReview) calls.flags.push(order.paymentReview.reason);
			return saved;
		},
		listHoldsEnded: async (now: Date) =>
			[...orders.values()].filter(
				(order) => order.status === 'awaiting_payment' && order.holdUntil && new Date(order.holdUntil) <= now,
			),
		listUnpaidOfShopper: async () => [...orders.values()].filter((row) => row.status === 'awaiting_payment'),
		listUnpaidShopOrders: async (cutoff: Date, limit: number, after: string | null = null) =>
			[...orders.values()]
				.filter(
					(order) =>
						order.status === 'awaiting_payment' &&
						order.channel === 'shop' &&
						new Date(order.lastPayAt ?? order.createdAt ?? 0) <= cutoff &&
						(!after || (order.createdAt ?? '') > after),
				)
				.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
				.slice(0, limit),
	};
	const adminOrders = {
		get: async (id: string) => {
			if (options.failGet === id) throw new Error('db down');
			return orders.get(id) as Order;
		},
		tell: async (before: Order, after: Order) => void calls.told.push(`${before.status}→${after.status}`),
		told: () => [],
		// The order's money as this stand-in reads it, the way its `settle` below does: paid by its received payments
		// against its total.
		summary: async (order: Order) => {
			const paid = payments
				.filter((row) => row.state === 'received')
				.reduce((sum, row) => sum + row.amountINR, 0);
			return {
				paymentStatus:
					paid >= order.totalINR
						? ('paid' as const)
						: paid > 0
							? ('part_paid' as const)
							: ('unpaid' as const),
				balance: { ...(order.balance as NonNullable<Order['balance']>), paidINR: paid },
			};
		},
		settle: async (
			order: Order,
			revision: number,
			_actor?: unknown,
			_at?: string,
			_context?: unknown,
			entry?: { kind: string; messages?: unknown[]; detail?: Record<string, unknown> },
		) => {
			if (savedMeanwhile > 0) {
				savedMeanwhile -= 1;
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
				);
			}
			if (entry) calls.entries.push(entry);
			const paid = payments
				.filter((row) => row.state === 'received')
				.reduce((sum, row) => sum + row.amountINR, 0);
			const placed = order.status === 'awaiting_payment' && paid >= order.totalINR;
			// The step that places the order spends its coupon uses, as AdminOrdersService.settle does.
			if (placed) await spendCouponUses(coupons, order, {} as never);
			return orderRepo.update(
				{
					...order,
					status: placed ? 'placed' : order.status,
					balance: options.noBalanceAfter
						? undefined
						: {
								...(order.balance as NonNullable<Order['balance']>),
								paidINR: paid,
								paidAheadINR: Math.max(0, paid - order.totalINR),
							},
				},
				revision,
			);
		},
	};
	const coupons = {
		keepUse: async () => {
			if (options.couponFails) throw options.couponFails;
			calls.uses += 1;
		},
		releaseUse: async () => {
			calls.usesGivenBack += 1;
			return true;
		},
	};
	const stock = {
		reserve: async () => {
			calls.reserve += 1;
			const sku = String(orders.get('ord_1')?.lines[0]?.sku);
			if (options.race === 'soldOut') throw outOfStock(sku);
			if (options.race === 'error') throw new Error('db down');
			if (options.soldOut?.length) throw outOfStock(sku);
		},
		/** The hold taken again, where the order already goes from. */
		keepAgain: async (order: Order) => {
			await stock.reserve();
			return order;
		},
		release: async () => {
			calls.release += 1;
		},
		unavailableLines: async () => {
			options.beforeKeep?.(orders);
			return options.soldOut ?? [];
		},
	};
	const report = (attempt: { id: string; amountMinor: number; currency: string }): PaymentReport => ({
		gateway: 'ccavenue',
		attemptId: attempt.id,
		gatewayReference: '313012345678',
		state: 'captured',
		amountMinor: attempt.amountMinor,
		currency: attempt.currency,
		failureReason: null,
		auditRecord: {},
		...status,
	});
	const ccavenue = {
		gateway: 'ccavenue' as const,
		createPayment: async (input: { attemptId: string }) => ({
			attemptId: input.attemptId,
			handoff: {
				kind: 'form-post' as const,
				url: 'https://test.ccavenue.com/pay',
				fields: { encRequest: 'x', access_code: 'y' },
			},
			auditRecord: {},
		}),
		verifyCallback: async (form: { attemptId: string }) => {
			const attempt = attempts.get(form.attemptId);
			if (!attempt) throw new Error('unreadable');
			return report(attempt);
		},
		fetchPaymentStatus: async (query: { attemptId: string }) => {
			const attempt = attempts.get(query.attemptId);
			return status === null || !attempt ? null : report(attempt);
		},
		refundPayment: async (input: { refundReference: string }) => {
			calls.refunds.push(input.refundReference);
			return {
				outcome: 'accepted' as const,
				refundReference: input.refundReference,
				refusalReason: null,
				refusalCode: null,
				auditRecord: {},
			};
		},
		fetchRefunds: async () => [],
	};
	const paypal = {
		...ccavenue,
		gateway: 'paypal' as const,
		createPayment: async (input: { attemptId: string }) => ({
			attemptId: input.attemptId,
			handoff: {
				kind: 'redirect' as const,
				url: 'https://www.sandbox.paypal.com/checkoutnow?token=5O190127TN364715T',
			},
			auditRecord: { paypal_order_id: '5O190127TN364715T' },
		}),
		fetchPaymentStatus: async (query: { attemptId: string; gatewayReference?: string | null }) => {
			const attempt = attempts.get(query.attemptId);
			if (!attempt || query.gatewayReference !== '5O190127TN364715T') return null;
			return {
				...report(attempt),
				gateway: 'paypal' as const,
				gatewayReference: '3C679366HH908993F',
				receivable: {
					grossAmount: 240,
					grossCurrency: 'USD',
					fee: 10.86,
					net: 229.14,
					receivableINR: 21_100.5,
					exchangeRate: { sourceCurrency: 'USD', targetCurrency: 'INR', value: 92.08 },
				},
			};
		},
		verifyWebhook: async () => options.verified ?? false,
	};
	const gateways = (options.gateways ? options.gateways({ inr: ccavenue, paypal }) : { inr: ccavenue, paypal }) as {
		inr: typeof ccavenue;
		paypal: typeof paypal;
	};
	// The shop's own refunds: a voucher made with the refund's intent, once per refund, then answered by the gateway.
	// Money of a voucher that is refunded has left its payment.
	const vouchers = new Map<
		string,
		{ id: string; eventKey: string; paymentId: string; ref: string; status: string }
	>();
	const refundedOn = (paymentId: string) => {
		const at = payments.findIndex((row) => row.id === paymentId);
		if (at >= 0)
			payments[at] = {
				...(payments[at] as OrderPayment),
				state: 'refunded',
				refundedINR: payments[at]?.amountINR,
			};
	};
	const refundVouchers = {
		automatic: async (
			_order: Order,
			payment: OrderPayment,
			refund: { reference: string; outcome: string; reason: string },
		) => {
			const eventKey = refundEvent.automatic(refund.reference);
			const kept = [...vouchers.values()].find((row) => row.eventKey === eventKey);
			if (kept) return kept;
			const status = refund.outcome === 'accepted' ? 'refunded' : 'waiting_for_gateway';
			const made = {
				id: `rf_${vouchers.size + 1}`,
				eventKey,
				paymentId: payment.id,
				ref: refund.reference,
				status,
			};
			vouchers.set(made.id, made);
			if (status === 'refunded') refundedOn(payment.id);
			return made;
		},
		retry: async (id: string) => {
			const voucher = vouchers.get(id) as { eventKey: string; paymentId: string; ref: string; status: string };
			const payment = payments.find((row) => row.id === voucher.paymentId);
			const port = payment?.gateway?.id === 'paypal' ? gateways.paypal : gateways.inr;
			const answer: { outcome: string } = await port.refundPayment({ refundReference: voucher.ref });
			// "Duplicate" is read from the gateway's own refund list, never taken as refunded.
			const listed: Array<{ refundReference: string }> =
				answer.outcome === 'duplicate' ? await port.fetchRefunds() : [];
			const refunded = answer.outcome === 'accepted' || listed.some((row) => row.refundReference === voucher.ref);
			voucher.status = refunded ? 'refunded' : 'failed';
			if (voucher.status === 'refunded') refundedOn(voucher.paymentId);
			return voucher;
		},
		get: async (id: string) => vouchers.get(id),
	};
	const service = new ShopPaymentsService(
		adminOrders as never,
		stock as never,
		{ issue: async () => 'RC/26-27/000001' } as never,
		{ check: async (...args: unknown[]) => void calls.checked.push(args) } as never,
		{
			listForShop: async () => (options.sold ?? ['INR', 'USD', 'EUR', 'GBP']).map((code) => ({ code })),
		} as never,
		(options.config ?? {
			payments: { ccavenue: { returnUrl: 'https://api.test/payments/ccavenue/return' } },
			media: { shopOrigin: 'https://shop.test' },
		}) as never,
		gateways as never,
		orderRepo as never,
		{
			findById: async (id: string) => attempts.get(id) ?? null,
			listByOrder: async (orderId: string) => [...attempts.values()].filter((row) => row.orderId === orderId),
			claim: async (attempt: PaymentAttempt) => !attempts.has(attempt.id) && !!attempts.set(attempt.id, attempt),
			save: async (attempt: PaymentAttempt) => {
				attempts.set(attempt.id, attempt);
				return attempt;
			},
			...answeredIn(attempts),
			listDue: async (now: Date) =>
				[...attempts.values()].filter(
					(row) => row.state === 'pending' && row.nextCheckAt && new Date(row.nextCheckAt) <= now,
				),
		} as never,
		{
			findByGatewayReference: async (gateway: string, reference: string) =>
				payments.find((row) => row.gateway?.id === gateway && row.reference === reference) ?? null,
			listByOrder: async (orderId: string) => payments.filter((row) => row.orderId === orderId),
			save: async (payment: OrderPayment) => {
				const at = payments.findIndex((row) => row.id === payment.id);
				if (at >= 0) payments[at] = payment;
				else payments.push(payment);
				return payment;
			},
		} as never,
		{
			findByGatewayRequestId: async () => options.request ?? null,
			listByOrder: async () => options.links ?? [],
		} as never,
		{
			findByUserId: async () => (options.noCart ? null : cart),
			save: async (next: typeof cart) => Object.assign(cart, next),
		} as never,
		coupons as never,
		{ getSettings: async () => null } as never,
		{
			// As the database does it: a step that fails leaves nothing behind.
			withTransaction: async <T>(work: (context: object) => Promise<T>) => {
				options.atTransaction?.(orders, payments);
				const before = { orders: [...orders], attempts: [...attempts], payments: [...payments] };
				try {
					return await work({});
				} catch (error) {
					orders.clear();
					for (const [id, order] of before.orders) orders.set(id, order);
					attempts.clear();
					for (const [id, attempt] of before.attempts) attempts.set(id, attempt);
					payments.splice(0, payments.length, ...before.payments);
					throw error;
				}
			},
		} as never,
		{
			// Written down in the step, under its place; sent after it.
			wait: async (_order: Order, templates: string[], names: object, _context: unknown, place: string) =>
				void calls.waiting.push(...templates.map((template) => ({ template, place, ...names }))),
			send: async (_order: Order, templates: string[]) => void calls.told.push(...templates),
		} as never,
		(options.books ?? null) as never,
		(options.refundVouchers === undefined
			? refundVouchers
			: typeof options.refundVouchers === 'function'
				? options.refundVouchers(refundVouchers)
				: options.refundVouchers) as never,
		(options.orderSettings ?? null) as never,
		(options.wallet ?? null) as never,
		(options.ledger ?? null) as never,
	);
	const shopper = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
	return {
		service,
		orders,
		placedEffects,
		attempts,
		payments,
		calls,
		cart,
		shopper,
		setStatus: (next: Partial<PaymentReport> | null) => {
			status = next;
		},
	};
}
