import { ConflictException, Logger } from '@nestjs/common';
import {
	Order,
	OrderSettings,
	type OrderPayment,
	type PaymentRequest,
	type RefundVoucher,
} from '@saha-textile/contracts';
import type { FoundPaymentRequest, PaymentRequestStatusReport } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { cancelClaims } from './payment-request-claims';

/**
 * What becomes of a payment request whatever its gateway answers, or doesn't: an order that changed while the gateway
 * was asked, late money whose refund can't be sent at once, a gateway that can't stop a link, one that is no longer
 * set up, and a request found by our own number only.
 */

const NOW = new Date('2026-12-22T06:00:00.000Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const STAFF = { id: 'adm_1', name: 'Ritu' };
const NUMBER = 'ST-2612-482190/Q1';

const settings = OrderSettings.parse({});
const balance = {
	goodsINR: 1_000,
	couponINR: 0,
	shippingINR: 0,
	totalINR: 1_000,
	paidINR: 0,
	dueINR: 1_000,
	paidAheadINR: 0,
};
const orderOf = (over: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-482190',
		currency: 'INR',
		lines: [],
		subtotalINR: 1_000,
		subtotalPaid: 1_000,
		totalINR: 1_000,
		totalPaid: 1_000,
		status: 'placed',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das', email: 'ananya@example.test' },
		balance,
		...over,
	});
/** An order saved before orders kept what they owe. */
const withoutBalance = () => ({ ...orderOf(), balance: undefined }) as unknown as Order;

const requestOf = (over: Partial<PaymentRequest> = {}): PaymentRequest =>
	({
		id: 'req_1',
		orderId: 'ord_1',
		number: NUMBER,
		gateway: 'ccavenue',
		currency: 'INR',
		amount: 1_000,
		amountINR: 1_000,
		rateFromINR: 1,
		markupPercent: 0,
		gatewayRequestId: 'qi_1',
		gatewayUrl: 'https://pay.example/1',
		tokenHash: 'hash',
		status: 'active',
		attempts: [],
		sends: [],
		sentTo: { email: 'ananya@example.test', mobile: null },
		replacedBy: null,
		lastCheckedAt: null,
		askAgainAt: null,
		expiresAt: '2026-12-29T06:00:00.000Z',
		createdAt: '2026-12-22T05:55:00.000Z',
		...over,
	}) as PaymentRequest;

const report = (
	state: PaymentRequestStatusReport['state'],
	paid: Array<{ gatewayReference: string; amountMinor: number }> = [],
): PaymentRequestStatusReport => ({
	gatewayRequestId: 'qi_1',
	state,
	payments: paid.map((row) => ({ ...row, currency: 'INR', at: NOW.toISOString(), method: 'upi' })),
	auditRecord: {},
});
const PAID = report('paid', [{ gatewayReference: 'cc-77', amountMinor: 100_000 }]);

type Settle = (order: Order, note: { detail: Record<string, unknown> }) => Order | Promise<Order>;
interface Options {
	order?: Order | (() => Order);
	requests?: PaymentRequest[];
	/** The gateway can't take a request back (CCAvenue's own links, as its adapter says). */
	cannotStop?: boolean;
	/** The gateway has been taken out of the set-up since the request was made. */
	noGateway?: boolean;
	status?: PaymentRequestStatusReport | Error;
	found?: FoundPaymentRequest | null | Error;
	settle?: Settle;
	/** What the refund vouchers' own steps answer; none are composed unless said. */
	refunds?: { automatic: () => Promise<RefundVoucher | null>; retry?: () => Promise<RefundVoucher> };
	books?: { paymentReceived: () => Promise<void> };
	changeFails?: Error;
}

function setup(over: Options = {}) {
	const rows = (over.requests ?? []).map((row) => ({ ...row }));
	const saved: OrderPayment[] = [];
	const settled: Array<{ order: Order; detail: Record<string, unknown> }> = [];
	const stopped: string[] = [];
	const looked: unknown[] = [];
	const told: unknown[][] = [];
	const answer = <T>(value: T | Error): T => {
		if (value instanceof Error) throw value;
		return value;
	};
	const current = () => (typeof over.order === 'function' ? over.order() : (over.order ?? orderOf()));
	const port = {
		gateway: 'ccavenue',
		stopsRequests: !over.cannotStop,
		requestReach: () => ({ email: true, sms: false, needs: 'email' }),
		createPaymentRequest: async () => ({
			gatewayRequestId: 'qi_new',
			url: 'https://pay.example/new',
			auditRecord: {},
		}),
		fetchPaymentRequestStatus: async () => answer(over.status ?? report('open')),
		findPaymentRequest: async (asked: unknown) => {
			looked.push(asked);
			return answer(over.found ?? null);
		},
		cancelPaymentRequest: async (id: string) => void stopped.push(id),
	};
	const claims = cancelClaims(
		() => rows,
		() => NOW.getTime(),
	);
	const requests = {
		...claims,
		listByOrder: async () => rows,
		findById: async (id: string) => rows.find((row) => row.id === id) ?? null,
		save: async (request: PaymentRequest) => void rows.push(request),
		change: async (...args: Parameters<typeof claims.change>) => {
			if (over.changeFails && rows.some((row) => row.gatewayRequestId)) throw over.changeFails;
			return claims.change(...args);
		},
	};
	const service = new PaymentRequestsService(
		{
			get: async () => current(),
			tell: async () => undefined,
			told: (_order: Order, keys: string[]) => keys.map((key) => ({ key })),
			settle: async (order: Order, _revision: number, _actor: unknown, _at: string, _c: unknown, note: never) => {
				const done = (await over.settle?.(order, note)) ?? order;
				settled.push({ order: done, detail: (note as { detail: Record<string, unknown> }).detail });
				return done;
			},
		} as never,
		{
			childNumber: async (_kind: string, number: string, n: number) => `${number}/Q${n}`,
			issue: async () => 'RV/26-27/000009',
		} as never,
		requests as never,
		{ findByGatewayReference: async () => null, save: async (row: OrderPayment) => void saved.push(row) } as never,
		{
			get: async () => ({
				...settings,
				adminPaymentMethods: { ...settings.adminPaymentMethods, paymentLink: true },
			}),
		} as never,
		{ get: async () => null } as never,
		new Map(over.noGateway ? [] : [['ccavenue', port]]) as never,
		{
			// As the database does: a transaction that fails leaves every request and payment as it was.
			withTransaction: async (work: (context: unknown) => Promise<unknown>) => {
				const before = { rows: rows.map((row) => ({ ...row })), saved: [...saved], settled: [...settled] };
				return work({}).catch((error: unknown) => {
					rows.splice(0, rows.length, ...before.rows);
					saved.splice(0, saved.length, ...before.saved);
					settled.splice(0, settled.length, ...before.settled);
					throw error;
				});
			},
		} as never,
		{
			media: { shopOrigin: 'https://shop.example' },
			cookies: { csrfSecret: 'unit-test-token-key' },
			jwt: { refreshSecret: 'unit-test-refresh-key' },
		} as never,
		{ isChannelEnabled: async () => true } as never,
		{
			plan: () => [],
			wait: async () => undefined,
			send: async (...args: unknown[]) => void told.push(args),
		} as never,
		(over.books ?? null) as never,
		null,
		over.refunds ? ({ get: () => over.refunds } as never) : null,
	);
	const row = (id = 'req_1') => rows.find((request) => request.id === id);
	return { service, rows, row, saved, settled, stopped, looked, told };
}

const refused = (code: string, params?: Record<string, unknown>) => ({
	response: { issues: [{ code, ...(params ? { params } : {}) }] },
});

const warn = vi.spyOn(Logger.prototype, 'warn');
beforeEach(() => {
	warn.mockReset().mockImplementation(() => undefined);
});

describe('a new request, and an order that changed meanwhile', () => {
	const press = (service: PaymentRequestsService, over: Record<string, unknown> = {}) =>
		service.create('ord_1', { amountINR: 500, revision: 0, ...over } as never, STAFF, NOW);

	it('refuses paise on a part amount, and an order staff no longer see as it is', async () => {
		await expect(press(setup().service, { amountINR: 500.5 })).rejects.toMatchObject(
			refused('whole_rupees', { dueINR: 1_000 }),
		);
		const { service, rows } = setup();
		await expect(press(service, { revision: 3 })).rejects.toMatchObject(refused('stale_revision'));
		expect(rows).toEqual([]);
	});

	it('says in the preview that one is still being made', async () => {
		const { service } = setup({ requests: [requestOf({ status: 'making' })] });
		await expect(service.preview('ord_1', {})).resolves.toMatchObject({ problem: 'being_made', dueINR: 1_000 });
	});

	it('stops the new request when the order was paid meanwhile, saying what is still due', async () => {
		// Settling ends every request that asks for more than is due (`AdminOrdersService.settle`).
		const paidMeanwhile = (left: Order) => {
			const made: ReturnType<typeof setup> = setup({
				settle: () => {
					for (const row of made.rows) row.status = 'cancelled';
					return left;
				},
			});
			return made;
		};
		const some = paidMeanwhile(orderOf({ balance: { ...balance, paidINR: 800, dueINR: 200 } }));
		await expect(press(some.service)).rejects.toMatchObject(refused('more_than_due', { dueINR: 200 }));
		expect(some.stopped).toEqual(['qi_new']);
		await expect(press(paidMeanwhile(withoutBalance()).service)).rejects.toMatchObject(
			refused('more_than_due', { dueINR: 0 }),
		);
	});

	it('is not the order’s when it ended while the gateway was asked, on an order that keeps no balance', async () => {
		const { service } = setup({ requests: [requestOf({ status: 'cancelled' })] });
		await expect(
			service.keep({ request: requestOf(), replaces: [] }, withoutBalance(), 0, STAFF, NOW, {} as never),
		).rejects.toMatchObject(refused('more_than_due', { dueINR: 0 }));
	});

	it('keeps the first reason when the database is away while the request is being stopped', async () => {
		const cancelled = orderOf({ status: 'cancelled' });
		let reads = 0;
		// Asked for on a placed order (read twice before the gateway answers), cancelled by the time it is saved.
		const { service, rows } = setup({
			order: () => ((reads += 1) > 2 ? cancelled : orderOf()),
			changeFails: new Error('no primary'),
		});
		// The gateway's id could be kept: only the writes after it fail.
		await expect(press(service)).rejects.toMatchObject(refused('more_than_due', { dueINR: 0 }));
		expect(rows).toMatchObject([{ status: 'making', gatewayRequestId: 'qi_new' }]);
	});
});

describe('money that comes on a cancelled order', () => {
	const cancelled = () => orderOf({ status: 'cancelled' });
	const voucher = (over: Partial<RefundVoucher> = {}) =>
		({
			id: 'rfv_1',
			number: 'RF/26-27/000001',
			status: 'waiting_for_gateway',
			amountINR: 1_000,
			reference: 'R1',
			...over,
		}) as RefundVoucher;
	const check = (service: PaymentRequestsService) => service.check('ord_1', 'req_1', STAFF, NOW);
	const made = (over: Options) => setup({ order: cancelled, requests: [requestOf()], status: PAID, ...over });

	it('is kept and flagged when a voucher can’t be made, whatever the reason', async () => {
		const refusal = new ConflictException('This buyer has no wallet');
		for (const [refunds, reason] of [
			[undefined, 'no refund voucher could be made'],
			[{ automatic: async () => null }, 'no refund voucher could be made'],
			[{ automatic: async () => Promise.reject(refusal) }, 'This buyer has no wallet'],
		] as const) {
			const { service, saved, settled } = made({ refunds });
			await expect(check(service)).resolves.toMatchObject({ recorded: true });
			expect(saved).toMatchObject([{ reference: 'cc-77', amountINR: 1_000 }]);
			expect(settled.map((row) => row.order.paymentReview)).toEqual([
				{ attemptId: NUMBER, reason: 'paidAfterCancel', at: NOW.toISOString() },
			]);
			expect(warn).toHaveBeenLastCalledWith(`Late payment of ${NUMBER} kept, not refunded: ${reason}`);
		}
	});

	it('records nothing when the database fails under the voucher or the payment, so the next check does it all', async () => {
		const down = new Error('no primary');
		const voucherFails = made({ refunds: { automatic: async () => Promise.reject(down) } });
		await expect(check(voucherFails.service)).rejects.toBe(down);
		expect(voucherFails.saved).toEqual([]);
		const booksFail = made({ books: { paymentReceived: async () => Promise.reject(down) } });
		await expect(check(booksFail.service)).rejects.toBe(down);
		expect(booksFail.row()).toMatchObject({ status: 'active', attempts: [] });
		expect(warn).not.toHaveBeenCalled();
	});

	it('tells the buyer once the refund is done, and leaves one still waiting to the refund round', async () => {
		const waits = made({ refunds: { automatic: async () => voucher(), retry: async () => voucher() } });
		await check(waits.service);
		expect(waits.told).toEqual([]);
		const goes = made({
			refunds: { automatic: async () => voucher(), retry: async () => voucher({ status: 'refunded' }) },
		});
		await check(goes.service);
		expect(goes.settled.at(-1)?.detail).toEqual({
			refund: 'R1',
			outcome: 'accepted',
			gateway: 'ccavenue',
			amountINR: 1_000,
		});
		expect(goes.told).toMatchObject([
			[{ id: 'ord_1' }, ['refund_processed'], { refundedINR: 1_000 }, expect.stringMatching(/^refund:pay_/)],
		]);
	});

	it('keeps the payment and its voucher when the refund can’t be asked for now', async () => {
		for (const [thrown, words] of [
			[new Error('gateway down'), 'gateway down'],
			['timed out', 'unknown'],
		] as const) {
			const { service, saved } = made({
				refunds: { automatic: async () => voucher(), retry: async () => Promise.reject(thrown) },
			});
			await expect(check(service)).resolves.toMatchObject({ recorded: true });
			expect(saved).toHaveLength(1);
			expect(warn).toHaveBeenLastCalledWith(`Refund RF/26-27/000001 is still to be sent or told: ${words}`);
		}
	});

	it('is an ordinary payment on a placed order that keeps no balance: nothing says it is too much', async () => {
		const { service, settled } = made({ order: withoutBalance() });
		await check(service);
		expect(settled).toHaveLength(1);
		expect(settled[0]?.order.paymentReview).toBeUndefined();
	});
});

describe('a link at its end', () => {
	const close = (over: Options) => {
		const made = setup({ requests: [requestOf()], ...over });
		return { ...made, end: made.service.closeAtEnd(requestOf(), NOW) };
	};

	it('ends at once at a gateway that can’t stop a request, whether or not it answers', async () => {
		for (const status of [new Error('timed out'), report('open'), report('pending')]) {
			const made = close({ cannotStop: true, status });
			await expect(made.end).resolves.toBe('expired');
			expect(made.stopped).toEqual([]);
			expect(made.row()?.lastCheckedAt).toBeNull();
		}
		const waits = close({ status: new Error('timed out') });
		await expect(waits.end).resolves.toBe('waiting');
		expect(waits.row()?.lastCheckedAt).toBe(NOW.toISOString());
	});

	it('is asked about again only while it can still be paid at its gateway', async () => {
		const ended = async (over: Options, request = requestOf(), end: 'expired' | 'cancelled' = 'expired') => {
			const made = setup({ ...over, requests: [request] });
			await expect(made.service.expire(request, end, NOW)).resolves.toBe(true);
			expect(made.settled).toMatchObject([{ detail: { number: NUMBER, expired: true } }]);
			return made.row();
		};
		expect(await ended({ cannotStop: true })).toMatchObject({ status: 'expired', askAgainAt: later(30) });
		expect(await ended({ cannotStop: true }, requestOf({ gatewayRequestId: null }))).toMatchObject({
			askAgainAt: null,
		});
		const stopped = await ended({}, requestOf(), 'cancelled');
		expect(stopped).toMatchObject({ status: 'expired', askAgainAt: null, gatewayCancelled: true });
		// A gateway taken out of the set-up can be asked nothing.
		const gone = await ended({ noGateway: true });
		expect(gone).toMatchObject({ askAgainAt: null });
		expect(gone).not.toHaveProperty('gatewayCancelled');
	});
});

describe('asking a gateway again what became of a request', () => {
	const again = async (over: Options, request: PaymentRequest) => {
		const made = setup({ ...over, requests: [request, ...(over.requests ?? [])] });
		await made.service.askAgain(request, NOW);
		return made;
	};
	const ended = (over: Partial<PaymentRequest> = {}) => requestOf({ status: 'cancelled', ...over });
	const making = (over: Partial<PaymentRequest> = {}) =>
		requestOf({ status: 'making', gatewayRequestId: null, gatewayUrl: null, ...over });

	it('stops asking once the gateway shows nothing, unless it can’t stop a link or isn’t set up now', async () => {
		const noId = ended({ gatewayRequestId: null });
		const nothing = await again({}, noId);
		expect(nothing.looked).toEqual([
			{ reference: NUMBER, orderNumber: 'ST-2612-482190', askedAt: '2026-12-22T05:55:00.000Z' },
		]);
		expect(nothing.row()?.askAgainAt).toBeNull();
		expect((await again({ cannotStop: true }, noId)).row()?.askAgainAt).toBe(later(30));
		expect((await again({ noGateway: true }, noId)).row()?.askAgainAt).toBe(later(30));
	});

	it('records money on a request the gateway names no id of, under our own number', async () => {
		const found = { gatewayRequestId: null, url: null, report: PAID };
		const { saved, row } = await again({ found }, ended({ gatewayRequestId: null }));
		expect(saved).toMatchObject([
			{ gateway: { id: 'ccavenue', attemptId: NUMBER, reference: 'cc-77', requestId: 'req_1' } },
		]);
		expect(row()).toMatchObject({ askAgainAt: null, attempts: [{ gatewayReference: 'cc-77' }] });
	});

	it('asks again in half an hour when there is no answer, and in two minutes while the request is being made', async () => {
		const lost = await again({ status: new Error('timed out') }, ended());
		expect(lost.row()?.askAgainAt).toBe(later(30));
		expect(warn).toHaveBeenLastCalledWith(`Request ${NUMBER} could not be looked up: timed out`);
		const unmade = await again({ found: new Error('timed out') }, making());
		expect(unmade.row()).toMatchObject({ status: 'making', askAgainAt: later(2) });
	});

	it('gives up one the gateway shows nothing of after ten minutes, asking on where it could still be paid', async () => {
		const old = making({ createdAt: later(-10) });
		expect((await again({}, old)).row()).toMatchObject({ status: 'failed', askAgainAt: null });
		expect((await again({ cannotStop: true }, old)).row()).toMatchObject({
			status: 'failed',
			askAgainAt: later(30),
		});
		const young = await again({}, making());
		expect(young.row()).toMatchObject({ status: 'making', askAgainAt: later(2) });
	});

	it('keeps the id of one found without its link, and makes one with its link the order’s own', async () => {
		const noLink = { gatewayRequestId: 'qi_9', url: null, report: report('open') };
		expect((await again({ found: noLink }, making())).row()).toMatchObject({
			status: 'making',
			gatewayRequestId: 'qi_9',
			gatewayUrl: null,
		});
		const whole = { ...noLink, url: 'https://pay.example/9' };
		expect((await again({ found: whole }, making())).row()).toMatchObject({
			status: 'active',
			gatewayRequestId: 'qi_9',
			gatewayUrl: 'https://pay.example/9',
		});
	});

	it('stops one the order refuses, and tries again when the database failed instead', async () => {
		const whole = { gatewayRequestId: 'qi_9', url: 'https://pay.example/9', report: report('open') };
		const refusedByOrder = await again({ found: whole, order: orderOf({ status: 'cancelled' }) }, making());
		expect(refusedByOrder.stopped).toEqual(['qi_9']);
		expect(refusedByOrder.row()).toMatchObject({ status: 'cancelled', askAgainAt: null });
		expect(warn).not.toHaveBeenCalled();
		const down = async () => Promise.reject(new Error('no primary'));
		await again({ found: whole, settle: down }, making());
		expect(warn).toHaveBeenLastCalledWith(`Request ${NUMBER} could not be looked up: no primary`);
	});

	it('leaves a request whose gateway isn’t set up now to be stopped when it is', async () => {
		const made = setup({ noGateway: true, requests: [making({ gatewayRequestId: 'qi_1' })] });
		await made.service.stopAtGateway(made.rows, NOW);
		expect(made.row()).toMatchObject({ status: 'cancelled', askAgainAt: later(30) });
	});
});

describe('Cancel', () => {
	it('answers that the request is not active when it was paid while its gateway was being asked', async () => {
		const made: ReturnType<typeof setup> = setup({ requests: [requestOf()] });
		const port = (made.service as unknown as { ports: Map<string, { cancelPaymentRequest: unknown }> }).ports;
		Object.assign(port.get('ccavenue') as object, {
			cancelPaymentRequest: async () => void Object.assign(made.row() as object, { status: 'paid' }),
		});
		await expect(made.service.cancel('ord_1', 'req_1', STAFF, NOW)).rejects.toMatchObject(
			refused('request_not_active'),
		);
		expect(made.row()?.status).toBe('paid');
		expect(made.settled).toEqual([]);
	});
});
