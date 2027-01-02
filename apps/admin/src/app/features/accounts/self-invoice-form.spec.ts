// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { DAY_REFUSED_SAID, dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { SelfInvoiceFormPage } from './self-invoice-form';

/** The words the admin ships for a refusal; every other key comes back as itself. */
const REFUSED = shippedWords('en', /^(si|pur)_problem_/);

const h = vi.hoisted(() => ({ reason: 'A second shop' as string | null, asked: vi.fn() }));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askReason: async (_modals: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		h.asked(ask);
		return h.reason === null ? null : ask.act(h.reason);
	},
}));

/** D2: record a reverse-charge supply, at the location that received it (audit A-02). */

const BARASAT = { id: 'loc_bar', name: 'Barasat warehouse', shortCode: 'BAR' };
const AGARTALA = { id: 'loc_aga', name: 'Agartala shop', shortCode: 'AGA' };

const rent = {
	templateCode: 'RS-RCM',
	templateVersion: 1,
	key: 'shop_rent',
	name: 'Rent of the shop (commercial property)',
	code: '997212',
	ratePercent: 18,
	expenseRole: 'rent',
	source: '13/2017',
};
const form = {
	suppliers: [
		{ id: 'sup_bose', name: 'Bose Properties', stateCode: '19' },
		{ id: 'sup_far', name: 'Far Transport', stateCode: '10' },
	],
	choices: [rent],
	placeOfSupply: '19',
	// Rule 47A's last day as the API reads it from RS-GST for the day received.
	dueBy: '2026-12-01',
};
const draft = {
	id: 'si_1',
	version: 3,
	status: 'draft',
	locationId: 'loc_bar',
	supplierId: 'sup_bose',
	supplierName: 'Bose Properties',
	rule: rent,
	forMonth: '2026-11',
	receivedOn: '2026-11-01',
	taxableINR: 60_000,
};

function setup(
	options: {
		id?: string;
		fail?: string | null;
		permissions?: string[];
		place?: string;
		dueBy?: string | null;
		/** The locations the person works at and can only look at; one of the first when left out. */
		worksAt?: object[];
		looksAt?: object[];
		draft?: object;
		form?: object;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const router = { navigate: vi.fn(async () => true) };
	const fail = () => throwError(() => ({ error: { error: { message: options.fail } } }));
	const gateway = {
		form: vi.fn(() =>
			of({
				...form,
				...options.form,
				placeOfSupply: options.place ?? '19',
				dueBy: 'dueBy' in options ? options.dueBy : form.dueBy,
			}),
		),
		get: vi.fn(() => of({ ...draft, ...options.draft })),
		create: vi.fn(() => (options.fail ? fail() : of({ ...draft, id: 'si_new', version: 0 }))),
		createIssued: vi.fn((..._args: unknown[]) =>
			options.fail ? fail() : of({ ...draft, id: 'si_2', number: 'SI/26-27/000003', status: 'issued' }),
		),
		save: vi.fn(() => (options.fail ? fail() : of({ ...draft, version: 4 }))),
		issue: vi.fn((..._args: unknown[]) =>
			of({ ...draft, id: 'si_1', number: 'SI/26-27/000002', status: 'issued' } as unknown),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SelfInvoiceFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})) },
			},
			{ provide: Router, useValue: router },
			{ provide: SelfInvoicesGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: {
					chip: () =>
						of({ choices: options.worksAt ?? [BARASAT], lookOnly: options.looksAt ?? [], current: null }),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['accounts.post']) } },
		],
	});
	const fixture = TestBed.createComponent(SelfInvoiceFormPage);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 0));
		}
	};
	return { fixture, page: fixture.componentInstance, gateway, notifier, router, settle };
}

const rentOfBose = (page: SelfInvoiceFormPage) => {
	page.supplierId.set('sup_bose');
	page.ruleKey.set('shop_rent');
	page.taxable.set('60000');
};

const refusal = (code: string, params: object = {}) =>
	throwError(() => ({ error: { error: { message: code, issues: [{ code, message: code, params }] } } }));

describe('a reverse-charge supply (D2)', () => {
	it('works out the tax as typed, within the State or from another, and the 30-day clock', async () => {
		const { page, gateway, settle } = setup();
		expect([page.placeName(), page.choice(), page.ready()]).toEqual(['—', null, false]);
		await settle();
		// The only location the person works at decides the State; nobody is asked for it.
		expect(gateway.form).toHaveBeenLastCalledWith(page.today, 'loc_bar');
		page.supplierId.set('sup_bose');
		page.ruleKey.set('shop_rent');
		page.taxable.set('60,000');
		expect([page.placeName(), page.interState(), page.halfRate()]).toEqual(['West Bengal (19)', false, 9]);
		expect(page.tax()).toMatchObject({ cgstINR: 5_400, sgstINR: 5_400, taxINR: 10_800 });
		// A new one opens on today, and on the latest month a supply can be for.
		const today = istDay(new Date());
		expect([page.receivedOn(), page.forMonth(), page.ready()]).toEqual([today, today.slice(0, 7), true]);
		page.supplierId.set('sup_far');
		expect([page.interState(), page.tax().igstINR]).toEqual([true, 10_800]);
		page.receivedOn.set('2026-11-01');
		expect(page.clock().by).toBe('2026-12-01');
		expect(page.clock().left).toBe(Math.round((Date.parse('2026-12-01') - Date.parse(today)) / 86_400_000));
		// Received while no rule 47A limit was in force: the API gives no last day, and no clock shows.
		const noLimit = setup({ dueBy: null });
		await noLimit.settle();
		expect(noLimit.page.clock()).toEqual({ by: null, left: 0 });
		expect(noLimit.fixture.nativeElement.querySelector('#si_clock')).toBeNull();
		// A taxable value that doesn't read as rupees holds the form back.
		noLimit.page.supplierId.set('sup_bose');
		noLimit.page.ruleKey.set('shop_rent');
		noLimit.page.taxable.set('abc');
		expect(noLimit.page.ready()).toBe(false);
		expect([page.day('2026-11-01'), page.inr(10_800)]).toEqual(['1 Nov 2026', '₹10,800.00']);
		page.taxable.set('abc');
		expect([page.tax().taxINR, page.ready()]).toEqual([0, false]);
		const unknown = setup({ place: '00' });
		await unknown.settle();
		expect(unknown.page.placeName()).toBe('00 (00)');
		expect(setup({ permissions: [] }).page.canPost()).toBe(false);
	});

	it('saves a new draft and opens it', async () => {
		const { page, gateway, router, notifier, settle } = setup();
		await settle();
		rentOfBose(page);
		await page.save();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({
				supplierId: 'sup_bose',
				ruleKey: 'shop_rent',
				taxableINR: 60_000,
				locationId: 'loc_bar',
				version: null,
			}),
		);
		expect(router.navigate).toHaveBeenCalledWith(['/accounts/self-invoices', 'si_new', 'edit']);
		expect(notifier.showSuccess).toHaveBeenCalled();
	});

	it('makes and issues a new one in one save; refused, it leaves no draft and keeps what was typed', async () => {
		const { page, gateway, router, notifier, settle } = setup();
		await settle();
		rentOfBose(page);
		gateway.createIssued.mockReturnValueOnce(refusal('month_locked') as never);
		await page.issue();
		expect(notifier.showError).toHaveBeenCalledWith(REFUSED['si_problem_month_locked']);
		expect([page.taxable(), page.busy(), router.navigate.mock.calls.length]).toEqual(['60000', false, 0]);
		await page.issue();
		const sent = { supplierId: 'sup_bose', ruleKey: 'shop_rent', taxableINR: 60_000, locationId: 'loc_bar' };
		expect(gateway.createIssued.mock.calls).toEqual(Array(2).fill([expect.objectContaining(sent)]));
		expect([gateway.create.mock.calls, gateway.issue.mock.calls]).toEqual([[], []]);
		expect(router.navigate).toHaveBeenLastCalledWith(['/accounts/self-invoices', 'si_2']);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
	});

	it('opens a draft with its own values, saves it by version, and says why a save was refused', async () => {
		const { page, gateway, router, settle } = setup({ id: 'si_1' });
		await settle();
		expect(page.taxable()).toBe('60000');
		expect([page.supplierId(), page.ruleKey(), page.forMonth()]).toEqual(['sup_bose', 'shop_rent', '2026-11']);
		await page.save();
		expect(gateway.save).toHaveBeenCalledWith('si_1', expect.objectContaining({ version: 3 }));
		expect(router.navigate).not.toHaveBeenCalled();
		page.taxable.set('');
		await page.save();
		expect(gateway.save).toHaveBeenLastCalledWith('si_1', expect.objectContaining({ taxableINR: 0, version: 4 }));
		for (const [fail, shown] of [
			['supplier_has_gstin', REFUSED['si_problem_supplier_has_gstin']],
			['Network down', 'Network down'],
		]) {
			const refused = setup({ fail });
			await refused.page.save();
			expect(refused.notifier.showError).toHaveBeenCalledWith(shown);
			expect(refused.page.busy()).toBe(false);
		}
		// A day the API refuses is said in the reader's words, never in its own English.
		const { page: other, gateway: api, notifier } = setup({ id: 'si_1' });
		for (const lang of ['en', 'bn'] as const) {
			const words = speak(lang);
			api.save.mockReturnValueOnce(throwError(() => dayRefused('selfInvoice.receivedOn')) as never);
			await other.save();
			expect(notifier.showError).toHaveBeenLastCalledWith(
				`${words['date_field_selfInvoice_receivedOn']} ${DAY_REFUSED_SAID[lang]}`,
			);
		}
		setDateLanguage('en');
	});
});

describe('where a reverse-charge supply was received (audit A-02)', () => {
	/** The locations offered, without the id the select gives each one it draws. */
	const offered = (page: SelfInvoiceFormPage) =>
		(page.locationOptions() as { value: string; label: string }[]).map(({ value, label }) => ({ value, label }));

	it('is asked of someone who works at two locations, and nothing is worked out until they say', async () => {
		const { page, gateway, settle } = setup({ worksAt: [BARASAT, AGARTALA] });
		await settle();
		expect([page.locationId(), gateway.form.mock.calls.length, page.placeName()]).toEqual(['', 0, '—']);
		expect(offered(page)).toEqual([
			{ value: 'loc_bar', label: 'Barasat warehouse (BAR)' },
			{ value: 'loc_aga', label: 'Agartala shop (AGA)' },
		]);
		page.pickLocation({ value: 'loc_aga' } as never);
		await settle();
		expect(gateway.form).toHaveBeenLastCalledWith(page.today, 'loc_aga');
		page.supplierId.set('sup_bose');
		page.ruleKey.set('shop_rent');
		page.taxable.set('100');
		expect(page.ready()).toBe(true);
		page.pickLocation({ value: '' } as never);
		expect([page.locationId(), page.ready()]).toEqual(['', false]);
		page.pickLocation({ value: 7 } as never);
		expect(page.locationId()).toBe('');
	});

	it('keeps a draft at its own location, named even when the person can only look at it', async () => {
		const looked = setup({ id: 'si_1', worksAt: [BARASAT], looksAt: [AGARTALA], draft: { locationId: 'loc_aga' } });
		await looked.settle();
		expect(offered(looked.page)).toEqual([
			{ value: 'loc_bar', label: 'Barasat warehouse (BAR)' },
			{ value: 'loc_aga', label: 'Agartala shop' },
		]);
		const closed = setup({ id: 'si_1', draft: { locationId: 'loc_gone' } });
		await closed.settle();
		expect(offered(closed.page)).toContainEqual({ value: 'loc_gone', label: 'loc_gone' });
	});

	it('says in words that the server keeps the change to those who work there', async () => {
		const { page, gateway, notifier, settle } = setup();
		await settle();
		gateway.create.mockReturnValueOnce(refusal('location_out_of_scope') as never);
		await page.save();
		expect(notifier.showError).toHaveBeenCalledWith(
			expect.stringContaining('location_problem_location_out_of_scope'),
		);
	});
});

describe('what a supplier can supply (NB-09)', () => {
	it('offers one registered for GST only what we pay the GST on whoever supplies it', async () => {
		const legal = { ...rent, key: 'legal', supplier: 'any', registeredPaper: 'self_invoice' };
		const freight = { ...rent, key: 'freight', supplier: 'any', registeredPaper: 'supplier_bill' };
		const { page, settle } = setup({
			form: {
				suppliers: [...form.suppliers, { id: 'sup_law', name: 'Law LLP', stateCode: '19', registered: true }],
				choices: [{ ...rent, supplier: 'unregistered' }, legal, freight],
			},
		});
		await settle();
		page.chooseSupplier('sup_bose');
		page.ruleKey.set('shop_rent');
		expect(page.choices().map((c) => c.key)).toEqual(['shop_rent', 'legal', 'freight']);
		page.chooseSupplier('sup_far');
		expect(page.ruleKey()).toBe('shop_rent');
		page.chooseSupplier('sup_law');
		expect([page.choices().map((c) => c.key), page.ruleKey()]).toEqual([['legal'], '']);
	});
});

describe('a second self-invoice of the same supplier, service and month', () => {
	const same = () => refusal('self_invoice_same_month', { number: 'SI/26-27/000001' }) as never;

	it('names the first one and is issued with the reason given', async () => {
		h.reason = 'A second shop';
		h.asked.mockClear();
		const { page, gateway, router, notifier, settle } = setup({ id: 'si_1' });
		await settle();
		gateway.issue.mockReturnValueOnce(same());
		await page.issue();
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({
				title: 'si_same_title',
				params: {
					number: 'SI/26-27/000001',
					supplier: 'Bose Properties',
					what: rent.name,
					month: 'November 2026',
				},
			}),
		);
		expect(gateway.issue).toHaveBeenLastCalledWith('si_1', 4, 'A second shop');
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
		expect(router.navigate).toHaveBeenLastCalledWith(['/accounts/self-invoices', 'si_1']);
		// Refused again: the pop-up is given the refusal's own words.
		const { act } = h.asked.mock.calls[0]?.[0] as { act: (reason: string) => Promise<unknown> };
		gateway.issue.mockReturnValueOnce(refusal('month_locked') as never);
		await expect(act('again')).rejects.toEqual({
			error: { message: REFUSED['si_problem_month_locked'] },
		});
	});

	it('asks the same of a new one, and sends all of it again with the reason', async () => {
		h.reason = 'A second shop';
		h.asked.mockClear();
		const { page, gateway, router, settle } = setup();
		await settle();
		rentOfBose(page);
		page.forMonth.set('2026-11');
		gateway.createIssued.mockReturnValueOnce(same());
		await page.issue();
		expect(h.asked.mock.calls[0]?.[0]).toMatchObject({
			params: { number: 'SI/26-27/000001', supplier: 'Bose Properties', what: rent.name, month: 'November 2026' },
		});
		const [first, second] = gateway.createIssued.mock.calls;
		expect(first?.[0]).not.toHaveProperty('sameMonthReason');
		expect(second?.[0]).toEqual({ ...(first?.[0] as object), sameMonthReason: 'A second shop' });
		expect(router.navigate).toHaveBeenLastCalledWith(['/accounts/self-invoices', 'si_2']);
	});

	it('is not issued when no reason is given: nothing of a new one is saved, and an open draft stays', async () => {
		h.reason = null;
		const fresh = setup();
		fresh.gateway.createIssued.mockReturnValueOnce(same());
		await fresh.page.issue();
		expect([fresh.router.navigate.mock.calls, fresh.gateway.create.mock.calls]).toEqual([[], []]);
		expect(fresh.notifier.showSuccess).not.toHaveBeenCalled();
		const open = setup({ id: 'si_1' });
		await open.settle();
		open.gateway.issue.mockReturnValueOnce(same());
		await open.page.issue();
		expect(open.router.navigate).not.toHaveBeenCalled();
	});

	it('is not asked about when the issue is refused for another reason', async () => {
		h.asked.mockClear();
		const { page, gateway, notifier, settle } = setup({ id: 'si_1' });
		await settle();
		gateway.issue.mockReturnValueOnce(refusal('month_locked') as never);
		await page.issue();
		expect(h.asked).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenCalledWith(REFUSED['si_problem_month_locked']);
	});
});
