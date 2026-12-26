import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { refused } from '@core/accounts/cash-short.testing';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { FxGateway } from '@core/fx/fx.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PaymentRouting, nextBanks } from './payment-routing';

import type { AdminPaymentRouting, LocationChip, PaymentRoutingWrite } from '@saha-textile/contracts';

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

const translate = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}:${JSON.stringify(params)}` : key;

const BARASAT = { id: 'loc_b', name: 'Barasat', shortCode: 'BST' };
const HOWRAH = { id: 'loc_h', name: 'Howrah', shortCode: 'HWH' };

async function setup(
	options: {
		routing?: 'never';
		permissions?: string[];
		opening?: string;
		chip?: Partial<LocationChip>;
		/** The page as it is drawn, with its date boxes. */
		drawn?: true;
	} = {},
) {
	const gateway = {
		routing: vi.fn(() => (options.routing === 'never' ? NEVER : of(ROUTING))),
		saveRouting: vi.fn((write: PaymentRoutingWrite) =>
			of({ ...ROUTING, settings: { ...ROUTING.settings, ...write } }),
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const rules = dayRules('2026-12-10');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: options.drawn
			? [
					TranslocoTestingModule.forRoot({
						langs: { en: {} },
						translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					}),
				]
			: [],
		providers: [
			rules.provider,
			provideTanStackQuery(new QueryClient()),
			{ provide: FxGateway, useValue: gateway },
			{
				provide: BanksGateway,
				useValue: {
					choices: () =>
						of({
							items: [
								{ id: 'bank_1', shortName: 'HDFC ··4521' },
								{ id: 'bank_2', shortName: 'SBI ··7788' },
							],
						}),
				},
			},
			{
				provide: LocationsGateway,
				useValue: {
					chip: () =>
						of({ current: null, choices: [BARASAT, HOWRAH], lookOnly: [], elsewhere: [], ...options.chip }),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			...(options.drawn
				? []
				: [{ provide: TranslocoService, useValue: { translate, getActiveLang: () => 'en' } }]),
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ['setting.edit'] } },
		],
	});
	if (!options.drawn) TestBed.overrideComponent(PaymentRouting, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(PaymentRouting);
	if (options.opening) fixture.componentRef.setInput('opening', options.opening);
	fixture.detectChanges();
	for (let i = 0; i < 20 && options.routing !== 'never' && !fixture.componentInstance.draft(); i += 1) {
		await new Promise((done) => setTimeout(done, 5));
		fixture.detectChanges();
	}
	return { page: fixture.componentInstance, gateway, notifier, fixture, asked: rules.asked };
}

describe('Settings › Payment method: the last cases', () => {
	it('does nothing before the settings arrive', async () => {
		const { page, gateway } = await setup({ routing: 'never', permissions: [] });
		expect(page.canEdit()).toBe(false);
		expect(page.draft()).toBeNull();
		page.patch({ paypalTakesNewPayments: false });
		expect(page.draft()).toBeNull();
		expect(page.takesNewPayments('ccavenue')).toBe(false);
		page.setTakesNewPayments('ccavenue', true);
		page.setTestMode('ccavenue', true);
		page.setPopup('inrCardRefused', false);
		expect(page.draft()).toBeNull();
		expect(page.changed()).toBe(false);
		await page.save();
		expect(gateway.saveRouting).not.toHaveBeenCalled();
	});

	it('is changed only by someone who may edit settings and works at every location', async () => {
		expect((await setup()).page.canEdit()).toBe(true);
		expect((await setup({ permissions: ['setting.index'] })).page.canEdit()).toBe(false);
		// Can only look at Howrah, or has no access to it: the API refuses their change of the company's gateway.
		expect((await setup({ chip: { choices: [BARASAT], lookOnly: [HOWRAH] } })).page.canEdit()).toBe(false);
		expect((await setup({ chip: { choices: [BARASAT], elsewhere: [HOWRAH] } })).page.canEdit()).toBe(false);
		// "Works at every location" holds in a shop whose locations are all switched off too.
		expect((await setup({ chip: { choices: [], maySeeAll: true } })).page.canEdit()).toBe(true);
	});

	it('reads PayPal’s own switch, and turning off a gateway that is not the active one changes nothing', async () => {
		const { page } = await setup();
		expect(page.canEdit()).toBe(true);
		expect(page.takesNewPayments('paypal')).toBe(true);
		expect(page.takesNewPayments('razorpay')).toBe(false);
		page.setTakesNewPayments('razorpay', false);
		expect(page.draft()?.activeInrGateway).toBe('ccavenue');
		expect(page.changed()).toBe(false);
		page.setTestMode('razorpay', true);
		page.setPopup('paypalChooseCurrency', false);
		expect(page.draft()).toMatchObject({
			testMode: { razorpay: true },
			popups: { paypalChooseCurrency: false },
		});
		expect(page.changed()).toBe(true);
	});

	it('says who saved first when the save was stale, and a plain line otherwise', async () => {
		const { page, gateway, notifier } = await setup();
		page.setTestMode('ccavenue', true);
		gateway.saveRouting.mockReturnValueOnce(
			throwError(() => ({
				error: {
					issues: [
						{
							code: 'stale_revision',
							message: 'Changed',
							params: { changedAt: '2026-11-19T07:00:00.000Z', changedBy: 'Asha Roy' },
						},
					],
				},
			})),
		);
		await page.save();
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining('fx_err_stale_revision_by'));
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining('Asha'));
		gateway.saveRouting.mockReturnValueOnce(throwError(() => new Error('down')));
		await page.save();
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining('pay_save_failed'));
		expect(page.saving()).toBe(false);
	});
});

describe('Settings › Payment method: each gateway’s bank and charges (brief 26 revision 8, E1, E2)', () => {
	it('starts a gateway’s banks from today, adds a change from its later day, and corrects a change on or before it', () => {
		const first = nextBanks([], 'bank_1', '2026-11-30');
		expect(first).toEqual([{ bankAccountId: 'bank_1', from: '2026-11-30' }]);
		expect(nextBanks(first, 'bank_1', '2026-12-05')).toEqual(first);
		expect(nextBanks(first, 'bank_2', '2026-12-05')).toEqual([
			...first,
			{ bankAccountId: 'bank_2', from: '2026-12-05' },
		]);
		expect(nextBanks(first, 'bank_2', '2026-11-30')).toEqual([{ bankAccountId: 'bank_2', from: '2026-11-30' }]);
	});

	it('shows the bank, asks the day of a change, and switches on only with keys and a bank', async () => {
		const { page } = await setup();
		expect(page.bankOf('ccavenue')).toBe('bank_1');
		expect(page.bankOf('paypal')).toBe('');
		expect(page.changingBank('ccavenue')).toBe(false);
		// No keys on this server: CCAvenue has a bank but can't be switched on.
		expect(page.canSwitchOn('ccavenue')).toBe(false);
		page.setBank('paypal', '');
		expect(page.bankOf('paypal')).toBe('');
		page.setBank('paypal', 'bank_1');
		expect(page.draft()?.paysInto.paypal).toEqual([{ bankAccountId: 'bank_1', from: page.fromOf('paypal') }]);
		page.setBank('ccavenue', 'bank_2');
		expect(page.changingBank('ccavenue')).toBe(true);
		page.setBankFrom('ccavenue', '2026-12-10');
		expect(page.draft()?.paysInto.ccavenue).toEqual([
			{ bankAccountId: 'bank_1', from: '2026-11-01' },
			{ bankAccountId: 'bank_2', from: '2026-12-10' },
		]);
		page.query.data()!.keysOnServer.ccavenue = true;
		expect(page.canSwitchOn('ccavenue')).toBe(true);
		expect(page.accounts.data()?.items).toHaveLength(2);
		expect(page.ways).toEqual(['card', 'upi', 'netBanking', 'wallet']);
	});

	it('fills in the server’s today for a change of bank, and saves no day its box refuses', async () => {
		const { page, gateway, notifier, fixture, asked } = await setup({ drawn: true });
		const el = fixture.nativeElement as HTMLElement;
		const shown = async () => {
			fixture.detectChanges();
			await fixture.whenStable();
			fixture.detectChanges();
		};
		const box = () => el.querySelector('#pay_bank_from_ccavenue');
		const save = async (from: string) => {
			pickDay(box(), from);
			await shown();
			await page.save();
		};
		await shown();
		expect(box()).toBeNull();
		page.setBank('ccavenue', 'bank_2');
		expect(page.dayWaits()).toBe(true);
		await shown();
		expect(asked).toEqual([expect.objectContaining({ field: 'gatewayBank.from', record: 'ccavenue' })]);
		expect(page.dayWaits()).toBe(false);
		expect(page.draft()?.paysInto.ccavenue.at(-1)).toEqual({ bankAccountId: 'bank_2', from: '2026-12-10' });
		// Past the furthest plan: the page says which box waits, and sends nothing.
		await save('2027-12-11');
		expect(notifier.showError).toHaveBeenLastCalledWith('pay_bank_day_waits');
		expect(gateway.saveRouting).not.toHaveBeenCalled();
		// What the API refuses all the same is said in words.
		gateway.saveRouting.mockReturnValueOnce(throwError(() => dayRefused('gatewayBank.from')));
		await save('2026-12-12');
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining('date_refused_other'));
		gateway.saveRouting.mockReturnValueOnce(throwError(() => refused('pay_bank_paid_into')));
		await page.save();
		expect(notifier.showError).toHaveBeenLastCalledWith('pay_bank_paid_into');
		await page.save();
		expect(gateway.saveRouting).toHaveBeenLastCalledWith(
			expect.objectContaining({
				paysInto: expect.objectContaining({
					ccavenue: [
						{ bankAccountId: 'bank_1', from: '2026-11-01' },
						{ bankAccountId: 'bank_2', from: '2026-12-12' },
					],
				}),
			}),
		);
		// The next change starts from a day of its own.
		expect(page.bankFrom()).toEqual({});
	});

	it('reads and changes the agreed charges for each way of paying', async () => {
		const { page } = await setup();
		expect(page.chargeOf('ccavenue', 'netBanking')).toEqual({ percent: 0, flatINR: 15, gstPercent: 18 });
		page.setCharge('ccavenue', 'card', 'percent', 1.75);
		expect(page.draft()?.expectedCharges.ccavenue.card).toEqual({ percent: 1.75, flatINR: 0, gstPercent: 18 });
		expect(page.changed()).toBe(true);
		// An emptied box is no charge; an emptied GST box is the law's rate again, never 0%.
		page.setCharge('ccavenue', 'card', 'percent', null);
		page.setCharge('ccavenue', 'card', 'gstPercent', null);
		expect(page.draft()?.expectedCharges.ccavenue.card).toEqual({ percent: 0, flatINR: 0, gstPercent: null });
	});

	it('opens on the gateway a worklist row names, CCAvenue otherwise, and still changes tab', async () => {
		expect((await setup()).page.tab()).toBe('ccavenue');
		expect((await setup({ opening: 'nowhere' })).page.tab()).toBe('ccavenue');
		const { page } = await setup({ opening: 'paypal' });
		expect(page.tab()).toBe('paypal');
		page.tab.set('razorpay');
		expect(page.tab()).toBe('razorpay');
	});

	it('changes nothing before the settings arrive', async () => {
		const { page } = await setup({ routing: 'never' });
		page.setBank('paypal', 'bank_1');
		page.setCharge('ccavenue', 'card', 'percent', 1);
		expect(page.draft()).toBeNull();
		expect(page.bankOf('paypal')).toBe('');
		expect(page.canSwitchOn('paypal')).toBe(false);
		expect(page.changingBank('paypal')).toBe(false);
		// No GST rate of its own: the API takes the law's rate for a payment fee (owner lock), never a screen copy.
		expect(page.chargeOf('ccavenue', 'card')).toEqual({ percent: 0, flatINR: 0, gstPercent: null });
	});
});
