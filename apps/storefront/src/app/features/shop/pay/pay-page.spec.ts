import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';

import { PayPage } from './pay-page';

interface Options {
	queryKey: unknown[];
	queryFn: () => Promise<unknown>;
	enabled: boolean;
	retry: boolean;
}
const held = vi.hoisted(() => ({ options: {} as Record<string, () => Options> }));
const data = signal<unknown>(undefined);
const walletData = signal<unknown>(undefined);
const refetch = vi.fn(async () => undefined);
vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: () => Options) => {
		const name = String(options().queryKey[0]);
		held.options[name] = options;
		return name === 'pay-page-wallet' ? { data: walletData, refetch } : { data, isError: () => false, refetch };
	},
}));

const render = (
	token: string | null,
	{ template = '', payWithWallet = vi.fn((_token: string, _body: unknown) => of<unknown>({ state: 'paid' })) } = {},
) => {
	const params = new BehaviorSubject(convertToParamMap(token ? { token } : {}));
	const payPage = vi.fn(() => of({ orderNumber: 'ST-1' }));
	const payPageWallet = vi.fn(() => of({ wallet: null }));
	const open = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ActivatedRoute, useValue: { paramMap: params } },
			{ provide: CheckoutGateway, useValue: { payPage, payPageWallet, payWithWallet } },
			{ provide: NgbModal, useValue: { open } },
		],
	});
	TestBed.overrideComponent(PayPage, { set: { imports: [], template } });
	const fixture = TestBed.createComponent(PayPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	const assign = vi.fn();
	(page as unknown as { doc: Document }).doc = { location: { assign } } as unknown as Document;
	return {
		page,
		payPage,
		payPageWallet,
		payWithWallet,
		open,
		assign,
		options: () => held.options['pay-page']?.() as Options,
		walletOptions: () => held.options['pay-page-wallet']?.() as Options,
	};
};

describe('PayPage', () => {
	it('reads the pay page by the link’s token, once, and only with a token', async () => {
		const { page, payPage, options } = render('tok-1');
		expect(page.token()).toBe('tok-1');
		expect(options()).toMatchObject({ queryKey: ['pay-page', 'tok-1'], enabled: true, retry: false });
		await expect(options().queryFn()).resolves.toEqual({ orderNumber: 'ST-1' });
		expect(payPage).toHaveBeenCalledWith('tok-1');
		expect(render(null).options().enabled).toBe(false);
	});

	it('is ready once the page has loaded', () => {
		const { page } = render('tok-1');
		data.set(undefined);
		expect(page.ready()).toBe(false);
		data.set({ orderNumber: 'ST-1' });
		expect(page.ready()).toBe(true);
	});

	it('writes money, the deadline in India’s time, and a dialable phone link', () => {
		const { page } = render('tok-1');
		expect(page.money(2500, 'INR')).toBe('₹2,500');
		expect(page.until('2026-11-24T06:30:00Z')).toBe('24 Nov, 12:00');
		expect(page.tel('+91 98300-12345')).toBe('tel:+919830012345');
	});

	it('names a £/$ link’s hours on the top line, and only the end for rupees or an older link in days (owner, 1 Dec)', () => {
		const { page } = render('tok-1');
		const link = { orderNumber: 'ST-2611-100002', expiresAt: '2026-12-02T11:41:00Z' };
		expect(page.leadKey({ ...link, lifeHours: 24 })).toBe('pay_lead_hours');
		expect(page.leadParams({ ...link, lifeHours: 24 })).toEqual({
			number: 'ST-2611-100002',
			until: '2 Dec, 17:11',
			hours: 24,
		});
		expect(page.leadKey({ ...link, lifeHours: 168 })).toBe('pay_lead');
		expect(page.leadKey({ ...link, lifeHours: null })).toBe('pay_lead');
		expect(page.leadKey(link)).toBe('pay_lead');
		expect(page.leadParams(link)).toMatchObject({ hours: null });
	});

	it('sends the shopper to the gateway only when Pay is pressed', () => {
		const { page, assign } = render('tok-1');
		page.pay('https://pay.example/start');
		expect(assign).toHaveBeenCalledWith('https://pay.example/start');
	});
});

/** ₹5,000 in the wallet against a ₹150 request for a split's extra delivery. */
const wallet = (over: Record<string, unknown> = {}) => ({
	balanceINR: 5_000,
	takesINR: 150,
	takes: 150,
	inrPerUnit: null,
	toPay: 0,
	heldINR: 0,
	holds: [],
	...over,
});
const link = { amount: 150, currency: 'INR', payUrl: 'https://ccavenue.example/inv/1' };

describe('PayPage: the wallet step (delivery charges brief Q7)', () => {
	it('reads the wallet for the link’s token, once, and only with a token', async () => {
		const { payPageWallet, walletOptions } = render('tok-1');
		expect(walletOptions()).toMatchObject({ queryKey: ['pay-page-wallet', 'tok-1'], enabled: true, retry: false });
		await expect(walletOptions().queryFn()).resolves.toEqual({ wallet: null });
		expect(payPageWallet).toHaveBeenCalledWith('tok-1');
		expect(render(null).walletOptions().enabled).toBe(false);
	});

	it('starts ticked, and covers a ₹ payment whole; unticking leaves the amount the link asks', () => {
		const { page } = render('tok-1');
		walletData.set(undefined);
		expect([page.wallet(), page.walletUsed(), page.toPay(150), page.walletHold()]).toEqual([
			null,
			false,
			150,
			null,
		]);
		walletData.set({ wallet: wallet() });
		expect([page.walletUsed(), page.toPay(150), page.walletLeftINR()]).toEqual([true, 0, 4_850]);
		expect([page.payKey(150, 'INR'), page.payShown(150)]).toEqual(['chk_pay_amount', 150]);
		page.useWallet.set(false);
		expect([page.walletUsed(), page.toPay(150), page.walletLeftINR(), page.payShown(150)]).toEqual([
			false,
			150,
			0,
			150,
		]);
	});

	it('pays the rest of a £ payment with PayPal, with our rate written out', () => {
		const { page } = render('tok-1');
		walletData.set({
			wallet: wallet({ balanceINR: 100, takesINR: 100, takes: 0.95, inrPerUnit: 106, toPay: 0.47 }),
		});
		expect([page.toPay(1.42), page.walletLeftINR()]).toEqual([0.47, 0]);
		expect([page.payKey(1.42, 'GBP'), page.payShown(1.42)]).toEqual(['chk_pay_paypal', 0.47]);
		expect([page.oneUnit('GBP'), page.rateWords(106), page.rupees(100)]).toEqual(['£1', '₹106.00', '₹100']);
		// "You pay the rest, £0.47, with PayPal…": the amount, then the words that start with the comma.
		const link = { amount: 1.42, currency: 'GBP' };
		expect([page.restMoney(link), page.restTail(link)]).toEqual(['£0.47', 'chk_pay_rest_paypal']);
		expect(page.restTail({ currency: 'INR' })).toBe('chk_pay_rest_inr');
	});

	it('greys the step when a dispute holds it all, and names the rest when it holds part (W23)', () => {
		const { page } = render('tok-1');
		const hold = { orderNumber: 'ST-2611-881068', amountINR: 4_680, since: 'x' };
		walletData.set({
			wallet: wallet({ balanceINR: 0, takesINR: 0, takes: 0, toPay: 150, heldINR: 4_680, holds: [hold] }),
		});
		expect(page.walletHold()).toEqual({
			all: true,
			key: 'chk_wallet_held_all',
			params: { amount: '₹4,680', order: 'ST-2611-881068' },
		});
		expect([page.walletUsed(), page.toPay(150)]).toEqual([false, 150]);
		walletData.set({ wallet: wallet({ heldINR: 500 }) });
		expect(page.walletHold()).toEqual({
			all: false,
			key: 'chk_wallet_held_part_no_order',
			params: { amount: '₹500', order: '' },
		});
	});
});

describe('PayPage: Pay with the wallet ticked (delivery charges brief Q7)', () => {
	it('goes straight to the gateway’s request without the wallet', async () => {
		const { page, assign, payWithWallet } = render('tok-1');
		walletData.set({ wallet: null });
		await page.payNow(link);
		expect(assign).toHaveBeenCalledWith(link.payUrl);
		expect(payWithWallet).not.toHaveBeenCalled();
	});

	it('sends what the screen showed, then shows the payment done when the wallet covered it all', async () => {
		const { page, payWithWallet, assign } = render('tok-1');
		walletData.set({ wallet: wallet() });
		refetch.mockClear();
		await page.payNow(link);
		expect(payWithWallet).toHaveBeenCalledWith('tok-1', { expected: { amount: 150, walletTakes: 150 } });
		expect(refetch).toHaveBeenCalledTimes(2);
		expect(assign).not.toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('opens the gateway’s new request for the rest, or the page again when it has no page of its own', async () => {
		const payWithWallet = vi.fn(() => of<unknown>({ state: 'redirect', url: 'https://ccavenue.example/inv/2' }));
		const { page, assign } = render('tok-1', { payWithWallet });
		walletData.set({ wallet: wallet({ balanceINR: 100, takesINR: 100, takes: 100, toPay: 50 }) });
		await page.payNow(link);
		expect(assign).toHaveBeenCalledWith('https://ccavenue.example/inv/2');
		const blank = render('tok-1', { payWithWallet: vi.fn(() => of<unknown>({ state: 'redirect', url: '' })) });
		refetch.mockClear();
		await blank.page.payNow(link);
		expect(blank.assign).not.toHaveBeenCalled();
		expect(refetch).toHaveBeenCalledTimes(2);
	});

	it('presses only once while a payment is on its way', async () => {
		const { page, payWithWallet } = render('tok-1');
		walletData.set({ wallet: wallet() });
		page.busy.set(true);
		await page.payNow(link);
		expect(payWithWallet).not.toHaveBeenCalled();
	});

	it('when staff sent a new link meanwhile, takes the new figures and opens the popup; without its popup, opens nothing', async () => {
		const refusal = {
			error: {
				error: {
					issues: [
						{
							code: 'checkout_amount_changed',
							params: {
								totalBefore: 1.42,
								totalAfter: 1.44,
								inrPerUnitAfter: 107.1,
								walletTakesBefore: 0.95,
								walletTakesAfter: 0.93,
							},
						},
					],
				},
			},
		};
		const payWithWallet = vi.fn(() => throwError(() => refusal));
		const { page, open } = render('tok-1', { template: '<ng-template #rateChanged></ng-template>', payWithWallet });
		walletData.set({
			wallet: wallet({ balanceINR: 100, takesINR: 100, takes: 0.95, inrPerUnit: 106, toPay: 0.47 }),
		});
		// The re-read answers the new figures before the page's own ones change: the popup takes the re-read's.
		refetch
			.mockImplementationOnce(async () => undefined)
			.mockImplementationOnce(
				async () =>
					({
						data: {
							wallet: wallet({
								balanceINR: 100,
								takesINR: 100,
								takes: 0.93,
								inrPerUnit: 107.1,
								toPay: 0.49,
							}),
						},
					}) as never,
			);
		await page.payNow({ ...link, amount: 1.42, currency: 'GBP' });
		expect(page.rateChange()).toEqual({
			currency: 'GBP',
			walletChanged: false,
			rateBefore: 106,
			rateAfter: 107.1,
			takesBefore: 0.95,
			takesAfter: 0.93,
			takesINR: 100,
			toPay: 0.49,
		});
		expect(open).toHaveBeenCalledOnce();
		expect(page.error()).toBeNull();
		const bare = render('tok-1', {
			payWithWallet: vi.fn(() =>
				throwError(() => ({ error: { issues: [{ code: 'checkout_amount_changed' }] } })),
			),
		});
		walletData.set({ wallet: wallet() });
		// The wallet was emptied meanwhile: the page reloads with none.
		refetch.mockImplementationOnce(async () => void walletData.set({ wallet: null }));
		await bare.page.payNow(link);
		expect(bare.page.rateChange()).toEqual({
			currency: 'INR',
			walletChanged: false,
			rateBefore: 0,
			rateAfter: 0,
			takesBefore: 0,
			takesAfter: 0,
			takesINR: 0,
			toPay: 0,
		});
		expect(bare.open).not.toHaveBeenCalled();
	});

	it('names the wallet when only it changed while the page was open: a link keeps its rate (owner, 1 Dec)', async () => {
		const refusal = {
			error: {
				error: {
					issues: [
						{
							code: 'checkout_amount_changed',
							params: {
								totalBefore: 1.42,
								totalAfter: 1.42,
								inrPerUnitAfter: 106,
								walletTakesBefore: 0.95,
								walletTakesAfter: 0.47,
							},
						},
					],
				},
			},
		};
		const { page, open } = render('tok-1', {
			template: '<ng-template #rateChanged></ng-template>',
			payWithWallet: vi.fn(() => throwError(() => refusal)),
		});
		walletData.set({
			wallet: wallet({ balanceINR: 100, takesINR: 100, takes: 0.95, inrPerUnit: 106, toPay: 0.47 }),
		});
		refetch
			.mockImplementationOnce(async () => undefined)
			.mockImplementationOnce(
				async () =>
					({
						data: {
							wallet: wallet({ balanceINR: 50, takesINR: 50, takes: 0.47, inrPerUnit: 106, toPay: 0.95 }),
						},
					}) as never,
			);
		await page.payNow({ ...link, amount: 1.42, currency: 'GBP' });
		expect(page.rateChange()).toMatchObject({
			walletChanged: true,
			takesBefore: 0.95,
			takesAfter: 0.47,
			toPay: 0.95,
		});
		expect(open).toHaveBeenCalledOnce();
	});

	it('says nothing was charged when Pay fails, and shows the page as it is now', async () => {
		const { page } = render('tok-1', { payWithWallet: vi.fn(() => throwError(() => new Error('down'))) });
		walletData.set({ wallet: wallet() });
		refetch.mockClear();
		await page.payNow(link);
		expect(page.error()).toBe('chk_pay_failed');
		expect(refetch).toHaveBeenCalledTimes(2);
		expect(page.busy()).toBe(false);
	});
});
