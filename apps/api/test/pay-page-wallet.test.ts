import { describe, expect, it, vi } from 'vitest';

import { hashPayToken } from '../src/admin-orders/payment-requests.service';
import { PayPageWalletController } from '../src/shop-checkout/pay-page-wallet.controller';
import { PayPageWalletService } from '../src/shop-checkout/pay-page-wallet.service';
import { ShopCheckoutModule } from '../src/shop-checkout/shop-checkout.module';

const NOW = new Date('2026-11-30T12:00:00.000Z');

/** A ₹150 request for a split's extra delivery, open until next week. */
const request = (over: Record<string, unknown> = {}) => ({
	id: 'req_1',
	orderId: 'ord_1',
	number: 'ST-2611-482190/Q1',
	gateway: 'ccavenue',
	currency: 'INR',
	amount: 150,
	amountINR: 150,
	rateFromINR: 1,
	markupPercent: 0,
	gatewayRequestId: 'cc_1',
	gatewayUrl: 'https://ccavenue.example/inv/1',
	tokenHash: hashPayToken('tok'),
	ourUrl: 'https://sahatextile.com/pay/tok',
	sentTo: { email: null, mobile: null },
	expiresAt: '2026-12-07T12:00:00.000Z',
	status: 'active',
	attempts: [],
	sends: [],
	replacedBy: null,
	lastCheckedAt: null,
	createdBy: 'staff_1',
	createdAt: '2026-11-30T10:00:00.000Z',
	...over,
});

const order = (over: Record<string, unknown> = {}) => ({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	totalINR: 10_180,
	totalPaid: 10_180,
	status: 'shipped',
	revision: 7,
	buyer: { kind: 'person', customerId: 'cus_1', businessId: null },
	...over,
});

/** A £ link for the same ₹150, sent at £1 = ₹106.00 (₹112.36 bare, with the 6% markup). */
const pounds = (over: Record<string, unknown> = {}) =>
	request({
		currency: 'GBP',
		gateway: 'paypal',
		amount: 1.42,
		amountINR: 150,
		rateFromINR: 0.0089,
		markupPercent: 6,
		...over,
	});

interface Setup {
	requests?: unknown[];
	found?: boolean;
	saved?: Record<string, unknown>;
	available?: number;
	whole?: number;
	rest?: Record<string, unknown>;
	notices?: boolean;
	port?: boolean;
	cancelFails?: boolean;
}

const setup = ({
	requests = [request()],
	found = true,
	saved = order(),
	available = 5_000,
	whole = available,
	rest = request({ id: 'req_2', amount: 50, amountINR: 50, gatewayUrl: 'https://ccavenue.example/inv/2' }),
	notices = true,
	port = true,
	cancelFails = false,
}: Setup = {}) => {
	const calls: unknown[][] = [];
	const repo = {
		findByTokenHash: vi.fn(async (hash: string) => (found && hash === hashPayToken('tok') ? request() : null)),
		listByOrder: vi.fn(async () => requests),
		save: vi.fn(async (row: unknown) => (calls.push(['save', row]), row)),
	};
	const cancelPaymentRequest = vi.fn(async (id: string) => {
		calls.push(['cancel', id]);
		if (cancelFails) throw new Error('gateway down');
	});
	const ports = new Map(port ? [['ccavenue', { cancelPaymentRequest }]] : []);
	const transactions = { withTransaction: async (work: (context: unknown) => unknown) => work('ctx') };
	const orders = {
		get: vi.fn(async () => saved),
		settle: vi.fn(
			async (
				o: Record<string, unknown>,
				revision: number,
				actor: unknown,
				at: string,
				context: unknown,
				entry: unknown,
			) => {
				calls.push(['settle', revision, actor, at, context, entry]);
				return { ...o, revision: revision + 1 };
			},
		),
		tell: vi.fn(async (before: unknown, after: unknown) => void calls.push(['tell', before, after])),
	};
	const create = vi.fn(async (...args: unknown[]) => (calls.push(['create', ...args]), rest));
	const spendWallet = vi.fn(async (o: unknown, share: unknown, context: unknown) => {
		calls.push(['spend', share, context]);
		return { id: 'pay_9', receiptNumber: 'RC-1' };
	});
	const wallet = {
		available: vi.fn(async () => available),
		balance: vi.fn(async () => whole),
		holds: vi.fn(async () => []),
	};
	const noticeService = {
		plan: vi.fn((_o: unknown, templates: readonly string[]) => templates.map((template) => ({ template }))),
		send: vi.fn(async (...args: unknown[]) => void calls.push(['send', ...args])),
	};
	const service = new PayPageWalletService(
		repo as never,
		ports as never,
		transactions as never,
		orders as never,
		{ create } as never,
		{ spendWallet } as never,
		wallet as never,
		notices ? (noticeService as never) : null,
	);
	return { service, calls, create, spendWallet, orders, noticeService, cancelPaymentRequest };
};

const kinds = (calls: unknown[][]) => calls.map((call) => call[0]);

describe('the pay page’s wallet step (delivery charges brief Q7)', () => {
	it('prices a ₹ request: the wallet takes it all, or part with the rest to pay', async () => {
		expect((await setup().service.view('tok', NOW)).wallet).toEqual({
			balanceINR: 5_000,
			takesINR: 150,
			takes: 150,
			inrPerUnit: null,
			toPay: 0,
			heldINR: 0,
			holds: [],
		});
		expect((await setup({ available: 100 }).service.view('tok', NOW)).wallet).toMatchObject({
			takesINR: 100,
			takes: 100,
			toPay: 50,
		});
	});

	it('prices a £ request at the link’s own rate, so the wallet’s share and the rest add up to the amount asked', async () => {
		const { service } = setup({ requests: [pounds()], available: 100 });
		expect((await service.view('tok', NOW)).wallet).toEqual({
			balanceINR: 100,
			takesINR: 100,
			takes: 0.95,
			inrPerUnit: 106,
			toPay: 0.47,
			heldINR: 0,
			holds: [],
		});
	});

	it('keeps a link’s own rate whatever ours is now: one sent at £1 = ₹94.34 stays at it (owner, 1 Dec)', async () => {
		// ₹1,500 at ₹94.34 is £15.90; ₹1,000 of it from the wallet, the other ₹500 is £5.30.
		const older = pounds({ amount: 15.9, amountINR: 1_500, rateFromINR: 0.01 });
		const { service } = setup({ requests: [older], available: 1_000 });
		expect((await service.view('tok', NOW)).wallet).toMatchObject({
			takes: 10.6,
			inrPerUnit: 94.34,
			toPay: 5.3,
		});
	});

	it('shows a wallet a dispute holds whole with nothing to take, and none for an empty wallet or no owner', async () => {
		expect((await setup({ available: 0, whole: 4_680 }).service.view('tok', NOW)).wallet).toMatchObject({
			balanceINR: 0,
			takesINR: 0,
			takes: 0,
			toPay: 150,
			heldINR: 4_680,
		});
		expect((await setup({ available: 0, whole: 0 }).service.view('tok', NOW)).wallet).toBeNull();
		expect((await setup({ saved: order({ buyer: undefined }) }).service.view('tok', NOW)).wallet).toBeNull();
	});

	it('opens the newest open request, offers nothing once none is open, and refuses a link that never existed', async () => {
		const older = request({ id: 'req_0', amount: 300, amountINR: 300, createdAt: '2026-11-29T10:00:00.000Z' });
		const gone = request({ id: 'req_x', amount: 999, amountINR: 999, status: 'replaced', createdAt: '2026-12-01' });
		const { service } = setup({ requests: [older, request(), gone], available: 1_000 });
		expect((await service.view('tok', NOW)).wallet?.takesINR).toBe(150);
		expect((await setup({ requests: [gone] }).service.view('tok', NOW)).wallet).toBeNull();
		await expect(setup({ found: false }).service.view('tok', NOW)).rejects.toMatchObject({ status: 404 });
		await expect(setup().service.view('other', NOW)).rejects.toMatchObject({ status: 404 });
	});
});

describe('paying a link with the wallet ticked (delivery charges brief Q7)', () => {
	const expected = (amount: number, walletTakes: number) => ({ expected: { amount, walletTakes } });

	it('pays the whole request from the wallet: the request is paid, the gateway’s own request cancelled, a receipt sent', async () => {
		const { service, calls, create, orders } = setup();
		expect(await service.pay('tok', expected(150, 150), NOW)).toEqual({ state: 'paid' });
		expect(create).not.toHaveBeenCalled();
		expect(kinds(calls)).toEqual(['spend', 'save', 'settle', 'cancel', 'tell', 'send']);
		expect(calls[0]).toEqual(['spend', { takesINR: 150, takes: 150 }, 'ctx']);
		expect(calls[1]?.[1]).toMatchObject({ id: 'req_1', status: 'paid' });
		expect(calls[2]?.slice(1, 3)).toEqual([7, { id: null, name: 'System' }]);
		expect(calls[2]?.[5]).toEqual({
			kind: 'payment',
			messages: [{ template: 'payment_receipt' }],
			detail: { method: 'wallet', amountINR: 150, request: 'ST-2611-482190/Q1' },
		});
		expect(calls[3]).toEqual(['cancel', 'cc_1']);
		expect(calls[5]?.slice(2)).toEqual([
			['payment_receipt'],
			{ payment: { id: 'pay_9', receiptNumber: 'RC-1' } },
			'pay_9',
		]);
		expect(orders.tell).toHaveBeenCalledOnce();
	});

	it('pays part from the wallet and opens the gateway’s new request for the rest, made before anything is spent', async () => {
		const { service, calls } = setup({ available: 100 });
		expect(await service.pay('tok', expected(150, 100), NOW)).toEqual({
			state: 'redirect',
			url: 'https://ccavenue.example/inv/2',
		});
		expect(kinds(calls)).toEqual(['create', 'spend', 'settle', 'tell', 'send']);
		expect(calls[0]?.slice(1)).toEqual([
			'ord_1',
			{ amountINR: 50, currency: 'INR', revision: 7 },
			{ id: null, name: 'System' },
			NOW,
			// The open link, so the rest keeps its rate (£/$ links brief Q2 A).
			request(),
		]);
	});

	it('sends the shopper back to the pay page when the new request has no gateway page of its own', async () => {
		const { service } = setup({ available: 100, rest: request({ id: 'req_2', gatewayUrl: null }) });
		expect(await service.pay('tok', expected(150, 100), NOW)).toEqual({ state: 'redirect', url: '' });
	});

	it('takes nothing and says what changed when the amount or the wallet’s share moved since the page loaded', async () => {
		const { service, calls } = setup({ requests: [pounds()], available: 100 });
		await expect(service.pay('tok', expected(1.42, 0.9), NOW)).rejects.toMatchObject({
			status: 409,
			response: {
				issues: [
					expect.objectContaining({
						code: 'checkout_amount_changed',
						params: {
							totalBefore: 1.42,
							totalAfter: 1.42,
							walletTakesBefore: 0.9,
							walletTakesAfter: 0.95,
							inrPerUnitAfter: 106,
						},
					}),
				],
			},
		});
		await expect(setup().service.pay('tok', expected(300, 150), NOW)).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ params: expect.objectContaining({ inrPerUnitAfter: 0 }) })],
			},
		});
		expect(calls).toEqual([]);
	});

	it('refuses a link with no open request, and a wallet with nothing to take', async () => {
		await expect(setup({ requests: [] }).service.pay('tok', expected(150, 150), NOW)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'request_not_active' })] },
		});
		for (const quiet of [setup({ available: 0, whole: 0 }), setup({ available: 0, whole: 4_680 })])
			await expect(quiet.service.pay('tok', expected(150, 0), NOW)).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code: 'wallet_unavailable' })] },
			});
	});

	it('sends no receipt for an order still waiting for its first payment, and needs no notices to work', async () => {
		const waiting = setup({ saved: order({ status: 'awaiting_payment' }) });
		await waiting.service.pay('tok', expected(150, 150), NOW);
		expect(waiting.calls.find((call) => call[0] === 'settle')?.[5]).toMatchObject({ messages: [] });
		expect(waiting.noticeService.send).not.toHaveBeenCalled();
		const silent = setup({ notices: false });
		expect(await silent.service.pay('tok', expected(150, 150), NOW)).toEqual({ state: 'paid' });
		expect(silent.calls.find((call) => call[0] === 'settle')?.[5]).toMatchObject({ messages: [] });
	});

	it('leaves a gateway request it can’t reach, or one without its own id, to expire by itself', async () => {
		const failing = setup({ cancelFails: true });
		expect(await failing.service.pay('tok', expected(150, 150), NOW)).toEqual({ state: 'paid' });
		expect(kinds(failing.calls)).toContain('cancel');
		const noPort = setup({ port: false });
		expect(await noPort.service.pay('tok', expected(150, 150), NOW)).toEqual({ state: 'paid' });
		const noId = setup({ requests: [request({ gatewayRequestId: null })] });
		await noId.service.pay('tok', expected(150, 150), NOW);
		expect(noId.cancelPaymentRequest).not.toHaveBeenCalled();
	});

	it('records the wallet’s share in the order’s own currency when the request is in another one', async () => {
		const pounds = order({ currency: 'GBP', totalINR: 10_600, totalPaid: 100 });
		const inPounds = setup({ saved: pounds });
		await inPounds.service.pay('tok', expected(150, 150), NOW);
		expect(inPounds.calls[0]?.[1]).toEqual({ takesINR: 150, takes: 1.42 });
		const nothingYet = setup({ saved: order({ currency: 'GBP', totalINR: 0, totalPaid: 0 }) });
		await nothingYet.service.pay('tok', expected(150, 150), NOW);
		expect(nothingYet.calls[0]?.[1]).toEqual({ takesINR: 150, takes: 150 });
	});

	it('records that share to the cent, half up (owner money rule, 19 Dec 2026)', async () => {
		const pounds = setup({ saved: order({ currency: 'GBP', totalINR: 10_000, totalPaid: 315 }) });
		await pounds.service.pay('tok', expected(150, 150), NOW);
		// ₹150 of a £315 order worth ₹10,000 is £4.725: £4.73 (the old rounding gave £4.72).
		expect(pounds.calls[0]?.[1]).toEqual({ takesINR: 150, takes: 4.73 });
	});
});

describe('the pay page wallet routes', () => {
	it('hand the link to the service, and are part of the shop checkout', async () => {
		const view = vi.fn(async () => ({ wallet: null }));
		const pay = vi.fn(async () => ({ state: 'paid' }));
		const controller = new PayPageWalletController({ view, pay } as never);
		expect(await controller.view('tok')).toEqual({ wallet: null });
		expect(await controller.pay('tok', { expected: { amount: 150, walletTakes: 150 } })).toEqual({ state: 'paid' });
		expect(view).toHaveBeenCalledWith('tok');
		expect(pay).toHaveBeenCalledWith('tok', { expected: { amount: 150, walletTakes: 150 } });
		expect(Reflect.getMetadata('controllers', ShopCheckoutModule)).toContain(PayPageWalletController);
		expect(Reflect.getMetadata('providers', ShopCheckoutModule)).toContain(PayPageWalletService);
	});
});
