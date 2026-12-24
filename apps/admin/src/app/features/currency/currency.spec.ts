import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { FxGateway } from '@core/fx/fx.gateway';
import { savedAtWords, shippingProblemText, staleSave } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PaymentRouting } from '@features/setting/payment-routing/payment-routing';

import { Currency, fxProblemKey, fxProblemText } from './currency';

import type {
	AdminFxOverview,
	AdminPaymentRouting,
	FxSettingsWrite,
	PaymentRoutingWrite,
} from '@saha-textile/contracts';

const OVERVIEW: AdminFxOverview = {
	settings: {
		source: 'stored',
		paypalFxaas: { approved: false, unavailableSince: null, lastQuoteAt: null },
		paypalMarkupPercent: 6,
		dailyFetch: { enabled: true, time: '12:30', lastRunAt: '2026-11-19T07:00:00.000Z', lastError: null },
		revision: 3,
		updatedBy: null,
	},
	currencies: [
		{
			code: 'USD',
			symbol: 'US$',
			stored: true,
			enabled: true,
			inrPerUnit: 88.42,
			setBy: 'fetch',
			setByName: null,
			setAt: '2026-11-19T07:00:00.000Z',
			examplePrice: 119.88,
		},
		{
			code: 'EUR',
			symbol: '€',
			stored: true,
			enabled: true,
			inrPerUnit: 101.8,
			setBy: 'staff',
			setByName: 'Moulik Patra',
			setAt: '2026-11-19T05:35:00.000Z',
			examplePrice: 104.13,
		},
		{
			code: 'GBP',
			symbol: '£',
			stored: false,
			enabled: false,
			inrPerUnit: null,
			setBy: null,
			setByName: null,
			setAt: null,
			examplePrice: null,
		},
	],
	canEditMarkup: false,
	exampleINR: 10_000,
	fetchUsesKey: false,
};

const ROUTING: AdminPaymentRouting = {
	settings: {
		activeInrGateway: 'ccavenue',
		paypalTakesNewPayments: true,
		testMode: { ccavenue: false, razorpay: false, paypal: false },
		popups: { paypalChooseCurrency: true, inrCardRefused: true },
		paysInto: { ccavenue: [{ bankAccountId: 'bank_1', from: '2026-11-01' }], razorpay: [], paypal: [] },
		expectedCharges: {
			ccavenue: {
				card: { percent: 2, flatINR: 0, gstPercent: 18 },
				upi: { percent: 0, flatINR: 0, gstPercent: 18 },
				netBanking: { percent: 0, flatINR: 15, gstPercent: 18 },
				wallet: { percent: 2, flatINR: 0, gstPercent: 18 },
			},
			razorpay: {
				card: { percent: 0, flatINR: 0, gstPercent: 18 },
				upi: { percent: 0, flatINR: 0, gstPercent: 18 },
				netBanking: { percent: 0, flatINR: 0, gstPercent: 18 },
				wallet: { percent: 0, flatINR: 0, gstPercent: 18 },
			},
		},
		revision: 0,
		updatedBy: null,
	},
	keysOnServer: { ccavenue: false, razorpay: false, paypal: false },
	built: { ccavenue: true, razorpay: false, paypal: false },
	clearing: {
		ccavenue: { ledgerId: 'led_cc', name: 'CCAvenue clearing' },
		razorpay: { ledgerId: null, name: 'Razorpay clearing' },
		paypal: { ledgerId: null, name: 'PayPal clearing' },
	},
};

const flush = async () => {
	for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 1));
};

const setup = async <T>(type: new (...args: never[]) => T) => {
	const gateway = {
		overview: vi.fn(() => of(OVERVIEW)),
		saveSettings: vi.fn((write: FxSettingsWrite) =>
			of({
				...OVERVIEW,
				settings: {
					...OVERVIEW.settings,
					source: write.source,
					paypalMarkupPercent: write.paypalMarkupPercent,
					dailyFetch: { ...OVERVIEW.settings.dailyFetch, ...write.dailyFetch },
					revision: write.revision + 1,
				},
			}),
		),
		setRate: vi.fn(() => of(OVERVIEW)),
		fetchNow: vi.fn(() => of({ ok: true, updated: ['USD', 'GBP'], problem: null, at: '2026-11-19T07:00:00.000Z' })),
		routing: vi.fn(() => of(ROUTING)),
		saveRouting: vi.fn((write: PaymentRoutingWrite) =>
			of({ ...ROUTING, settings: { ...ROUTING.settings, ...write, revision: write.revision + 1 } }),
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const modal = { open: vi.fn(() => ({ close: vi.fn() })) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: FxGateway, useValue: gateway },
			{
				provide: BanksGateway,
				useValue: { choices: () => of({ items: [{ id: 'bank_1', shortName: 'HDFC ··4521' }] }) },
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}:${JSON.stringify(params)}` : key,
					getActiveLang: () => 'en',
				},
			},
			{
				provide: AuthStore,
				useValue: { permissions: () => ['currency.index', 'currency.edit', 'setting.edit'] },
			},
			{ provide: NgbModal, useValue: modal },
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	fixture.detectChanges();
	for (let i = 0; i < 40; i += 1) {
		await new Promise((done) => setTimeout(done, 5));
		fixture.detectChanges();
	}
	return { page: fixture.componentInstance, gateway, notifier, modal };
};

describe('Admin › Currencies (brief fx01–fx03)', () => {
	it('reads each row as the brief writes it', async () => {
		const { page } = await setup(Currency);
		const [usd, eur, gbp] = OVERVIEW.currencies as [never, never, never];
		expect(page.setBy(usd)).toBe('fx_set_by_fetch');
		expect(page.setBy(eur)).toBe('fx_set_by_staff:{"name":"Moulik"}');
		expect(page.setBy(gbp)).toBe('—');
		expect(page.when('2026-11-19T07:00:00.000Z')).toBe('19 Nov, 12:30');
		expect(page.example(usd, 10_000)).toBe('₹10,000 → US$119.88');
		expect(page.example(gbp, 10_000)).toBe('—');
		expect(page.rate(88.42)).toBe('88.42');
		expect(page.rate(122.9861)).toBe('122.99');
		expect(page.currencyName('USD')).toBe('US Dollar');
		// The brief's name, not the browser's "British Pound".
		expect(page.currencyName('GBP')).toBe('fx_name_GBP');
		expect(page.paypalDown()).toBeNull();
	});

	it('saves each change as it is made (no Save button in fx01), one at a time on the latest revision', async () => {
		const { page, gateway } = await setup(Currency);
		page.patch({ fetchEnabled: false });
		page.patch({ fetchTime: '09:00' });
		await flush();
		expect(gateway.saveSettings.mock.calls.map(([write]) => write)).toEqual([
			{ source: 'stored', paypalMarkupPercent: 6, dailyFetch: { enabled: false, time: '12:30' }, revision: 3 },
			{ source: 'stored', paypalMarkupPercent: 6, dailyFetch: { enabled: false, time: '09:00' }, revision: 4 },
		]);
		expect(page.draft()).toMatchObject({ fetchEnabled: false, fetchTime: '09:00' });
		// Nothing changed: nothing sent.
		await page.save();
		expect(gateway.saveSettings).toHaveBeenCalledTimes(2);
	});

	it('takes the fetch time as 24-hour "12:30" and refuses anything else', async () => {
		const { page, gateway, notifier } = await setup(Currency);
		page.setFetchTime('7:5 pm');
		expect(notifier.showError).toHaveBeenCalledWith('fx_err_time');
		expect(page.draft()?.fetchTime).toBe('12:30');
		expect(gateway.saveSettings).not.toHaveBeenCalled();
		page.setFetchTime(' 18:05 ');
		await flush();
		expect(gateway.saveSettings).toHaveBeenCalledWith(
			expect.objectContaining({ dailyFetch: { enabled: true, time: '18:05' } }),
		);
	});

	it('fetches now and types a rate', async () => {
		const { page, gateway, notifier, modal } = await setup(Currency);
		await page.fetchNow();
		expect(notifier.showSuccess).toHaveBeenCalledWith('fx_fetched:{"count":2}');

		page.edit(OVERVIEW.currencies[2] as never);
		expect(page.editing()).toMatchObject({ inrPerUnit: null, enabled: true });
		page.patchEditing({ inrPerUnit: 116.95 });
		await page.saveRate();
		expect(gateway.setRate).toHaveBeenCalledWith('GBP', { inrPerUnit: 116.95, enabled: true });

		// Switching off without a new rate sends only the switch.
		page.edit(OVERVIEW.currencies[0] as never);
		page.patchEditing({ enabled: false });
		await page.saveRate();
		expect(gateway.setRate).toHaveBeenLastCalledWith('USD', { enabled: false });
		expect(modal.open).toHaveBeenCalledTimes(0); // no popup template without a view
	});

	it('names the server’s refusals', () => {
		expect(fxProblemKey({ error: { code: 'super_admin_only' } })).toBe('fx_err_super_admin_only');
		expect(fxProblemKey({ error: { issues: [{ code: 'rate_required' }] } })).toBe('fx_err_rate_required');
		expect(fxProblemKey(new Error('offline'))).not.toMatch(/^fx_err_/);
	});

	it('reads the code from issues on the API’s real envelope (outer code is only the transport outcome)', () => {
		// HttpErrorResponse.error is the body: { error: { code, message, issues, requestId } }.
		const envelope = (code: string, issue: string) => ({
			error: { error: { code, message: 'x', issues: [{ path: ['request'], message: 'x', code: issue }] } },
		});
		expect(fxProblemKey(envelope('validation_failed', 'super_admin_only'))).toBe('fx_err_super_admin_only');
		expect(fxProblemKey(envelope('validation_failed', 'stale_revision'))).toBe('fx_err_stale_revision');
		expect(fxProblemKey(envelope('validation_failed', 'rate_required'))).toBe('fx_err_rate_required');
		// Shipping's codes fall through to the shipping pages' words.
		expect(fxProblemKey(envelope('validation_failed', 'unknown_product'))).toBe('ship_err_unknown_product');
		expect(fxProblemKey({ error: { error: { code: 'forbidden', issues: [] } } })).toBe('ship_err_general');
	});

	it('names who saved first and when (brief edge case), or "you" from another tab', () => {
		const translate = (key: string, params?: Record<string, string>) =>
			params ? `${key}:${JSON.stringify(params)}` : key;
		const stale = (params?: Record<string, string | number>) => ({
			error: {
				error: {
					code: 'validation_failed',
					message: 'x',
					issues: [
						{ path: ['revision'], message: 'x', code: 'stale_revision', ...(params ? { params } : {}) },
					],
				},
			},
		});
		const now = new Date();
		const at = now.toISOString();
		const time = savedAtWords(at, now);
		expect(time).toMatch(/^\d{2}:\d{2}$/);
		expect(fxProblemText(stale({ changedAt: at, changedBy: 'Store Manager' }), { translate })).toBe(
			`fx_err_stale_revision_by:${JSON.stringify({ name: 'Store', when: time })}`,
		);
		expect(fxProblemText(stale({ changedAt: at, changedBy: 'Moulik', changedByYou: 1 }), { translate })).toBe(
			`fx_err_stale_revision_you:${JSON.stringify({ when: time })}`,
		);
		// A gone account still gets a time; no time at all keeps the plain line.
		expect(shippingProblemText(stale({ changedAt: at }), { translate })).toBe(
			`ship_err_stale_revision_by:${JSON.stringify({ name: 'ship_someone_else', when: time })}`,
		);
		expect(shippingProblemText(stale(), { translate })).toBe('ship_err_stale_revision');
		expect(staleSave(stale({ changedAt: at }))).toEqual({ changedAt: at, changedBy: null, byYou: false });
		expect(
			staleSave({ error: { error: { code: 'forbidden', issues: [{ code: 'super_admin_only' }] } } }),
		).toBeNull();
		// Another day shows the date too, India time, English digits.
		expect(savedAtWords('2026-11-19T12:30:00.000Z', new Date('2026-11-20T12:00:00.000Z'))).toBe('19 Nov, 18:00');
	});

	it('names who saved first in the toast after a refused save', async () => {
		const { page, gateway, notifier } = await setup(Currency);
		gateway.saveSettings.mockReturnValueOnce(
			throwError(() => ({
				error: {
					error: {
						code: 'validation_failed',
						issues: [
							{
								code: 'stale_revision',
								params: { changedAt: '2026-11-19T12:30:00.000Z', changedBy: 'Manager' },
							},
						],
					},
				},
			})),
		);
		page.patch({ fetchTime: '12:45' });
		await flush();
		expect(notifier.showError).toHaveBeenCalledWith(expect.stringMatching(/^fx_err_stale_revision_by:.*"Manager"/));
		expect(page.draft()?.fetchTime).toBe('12:30');
	});

	it('shows a failed save and puts the saved value back', async () => {
		const { page, gateway, notifier } = await setup(Currency);
		gateway.saveSettings.mockReturnValueOnce(throwError(() => ({ error: { code: 'super_admin_only' } })));
		page.patch({ markup: 7 });
		await flush();
		expect(notifier.showError).toHaveBeenCalledWith('fx_err_super_admin_only');
		expect(page.draft()?.markup).toBe(6);
	});
});

describe('Settings › Payment method (brief pay01)', () => {
	it('switches gateways, test mode and popups, then saves', async () => {
		const { page, gateway, notifier } = await setup(PaymentRouting);
		expect(page.foreignCurrencies).toBe('US$ · £ · € · C$ · A$ · S$ · NZ$');
		expect(page.takesNewPayments('ccavenue')).toBe(true);
		expect(page.takesNewPayments('razorpay')).toBe(false);
		page.setTakesNewPayments('ccavenue', false);
		expect(page.draft()?.activeInrGateway).toBeNull();
		page.setTakesNewPayments('ccavenue', true);
		page.setTakesNewPayments('paypal', false);
		page.setTestMode('ccavenue', true);
		page.setPopup('inrCardRefused', false);
		expect(page.changed()).toBe(true);
		await page.save();
		expect(gateway.saveRouting).toHaveBeenCalledWith({
			activeInrGateway: 'ccavenue',
			paypalTakesNewPayments: false,
			testMode: { ccavenue: true, razorpay: false, paypal: false },
			popups: { paypalChooseCurrency: true, inrCardRefused: false },
			paysInto: ROUTING.settings.paysInto,
			expectedCharges: ROUTING.settings.expectedCharges,
			revision: 0,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('pay_saved');
		await flush();
		// The settings page's Save button saves this tab only when something on it changed.
		expect(page.changed()).toBe(false);
		await page.save();
		expect(gateway.saveRouting).toHaveBeenCalledTimes(1);
	});
});
