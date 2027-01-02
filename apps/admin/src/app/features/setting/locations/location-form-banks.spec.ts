import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationFormPage } from './location-form';
import { LocationsListPage } from './locations-list';

/**
 * A location's bank accounts (brief 26 B7) and why it can't be switched off or lose a shift (B8): the accounts used
 * there are ticked on its form, a location without one is flagged on the list, and each refusal lists what remains.
 */

const WORDS = {
	location_problem_in_use: 'Still open here: {{list}}',
	location_in_use_cash_sheet: '{{count}} cash sheet',
	location_in_use_stock: '{{count}} items in stock',
	location_problem_shift_in_use: 'Shift {{shift}} is still worked by {{people}}',
	location_problem_short_code_taken: 'That short code is taken',
	location_save_failed: 'Could not save',
	bank_problem_bank_account_not_found: 'That bank account no longer exists.',
};

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const place = (over: Record<string, unknown> = {}) => ({
	id: 'loc_b',
	name: 'Barasat',
	shortCode: 'BRS',
	warehouse: true,
	store: true,
	office: false,
	courierPickup: false,
	shipsOnline: false,
	showOnStoresPage: false,
	storeLocationId: null,
	address: '12 Station Road',
	pin: '700124',
	city: 'Barasat',
	stateCode: '19',
	phone: '',
	openingHours: '',
	shopsEstablishmentNo: '',
	gstRegistrationId: null,
	invoiceIdentity: 'location',
	counterCashBox: false,
	pettyCashFloatINR: 0,
	active: true,
	createdAt: '2026-11-01T00:00:00.000Z',
	updatedAt: '2026-11-20T00:00:00.000Z',
	updatedBy: null,
	people: 4,
	needsBank: false,
	...over,
});

const bank = (id: string, locationIds: string[], active = true) => ({
	id,
	shortName: `Bank ${id}`,
	numberShown: `XXXX${id}`,
	active,
	locationIds,
});
const BANKS = { items: [bank('b1', ['loc_b']), bank('b2', ['loc_g']), bank('b3', ['loc_b'], false)] };

interface Options {
	id?: string | null;
	permissions?: string[];
	banks?: unknown;
	gateway?: Record<string, unknown>;
}

async function locationForm(options: Options = {}) {
	TestBed.resetTestingModule();
	const id = options.id === undefined ? 'loc_b' : options.id;
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const locations = {
		list: vi.fn(() => of([place()])),
		create: vi.fn((_body: unknown) => of({ id: 'loc_new' })),
		save: vi.fn((saveId: string, _body: unknown) => of({ id: saveId })),
		setActive: vi.fn(() => of({})),
		...options.gateway,
	};
	const banks = {
		list: vi.fn(() => of(options.banks === undefined ? BANKS : options.banks)),
	};
	TestBed.configureTestingModule({
		imports: [
			LocationFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			// The signatures a location's documents may stamp (locations brief §9b), read without the network.
			{ provide: DocumentFormatService, useValue: { signatures: () => of({ signatures: [] }) } },
			provideTanStackQuery(queries),
			// Settings › Shop details: a new location starts in the company's home State (audit MC-05).
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{ provide: LocationsGateway, useValue: locations },
			{ provide: BanksGateway, useValue: banks },
			{ provide: CompanyGateway, useValue: { registrations: () => of([]) } },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? ['setting.index', 'location.edit', 'accounts.edit']),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(id ? { id } : {})) },
			},
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(LocationFormPage);
	fixture.detectChanges();
	await settle(fixture);
	const el = fixture.nativeElement as HTMLElement;
	const tick = (bankId: string) => el.querySelector(`#location_bank_${bankId}`) as HTMLInputElement | null;
	return { fixture, page: fixture.componentInstance, el, tick, locations, banks, notifier, invalidate, navigate };
}

describe('the bank accounts used at a location (B7)', () => {
	it('offers the accounts in use to tick, those used here already ticked', async () => {
		const { page, el, tick } = await locationForm();
		expect(page.bankChoices().map((b) => b.id)).toEqual(['b1', 'b2']);
		expect([tick('b1')?.checked, tick('b2')?.checked, tick('b3'), tick('b1')?.disabled]).toEqual([
			true,
			false,
			null,
			false,
		]);
		const label = tick('b2')?.closest('label') as HTMLElement;
		expect(label.textContent?.replace(/\s+/g, ' ').trim()).toBe('Bank b2 XXXXb2');
		expect(el.textContent).toContain('location_banks_help');
	});

	it('ticks none on a new location, and only shows the ticks to someone who may change them', async () => {
		const fresh = await locationForm({ id: null });
		expect([fresh.page.isNew(), fresh.page.ticked(), fresh.tick('b1')?.checked]).toEqual([true, [], false]);
		const reader = await locationForm({ permissions: ['setting.index', 'accounts.edit'] });
		expect([reader.tick('b1')?.disabled, reader.tick('b2')?.disabled]).toEqual([true, true]);
		const noAccounts = await locationForm({ permissions: ['setting.index', 'location.edit'] });
		expect([noAccounts.banks.list.mock.calls.length, noAccounts.tick('b1'), noAccounts.page.bankChoices()]).toEqual(
			[0, null, []],
		);
		expect(noAccounts.el.textContent).not.toContain('location_banks_help');
	});

	it('shows no ticks when there are no accounts in use', async () => {
		for (const banks of [{}, { items: [bank('b3', ['loc_b'], false)] }]) {
			const { page, el } = await locationForm({ banks });
			expect([page.bankChoices(), el.textContent?.includes('location_banks_help')]).toEqual([[], false]);
		}
	});

	it('ticks and unticks, then saves exactly those with the location, and reads the accounts again', async () => {
		const { fixture, page, tick, locations, invalidate, notifier, navigate } = await locationForm();
		tick('b2')?.click();
		await settle(fixture);
		expect([page.bankTicks(), page.ticked()]).toEqual([{ b2: true }, ['b1', 'b2']]);
		tick('b1')?.click();
		await settle(fixture);
		expect([page.bankTicks(), page.ticked(), tick('b1')?.checked, tick('b2')?.checked]).toEqual([
			{ b2: true, b1: false },
			['b2'],
			false,
			true,
		]);
		(fixture.nativeElement.querySelector('#location_save') as HTMLButtonElement).click();
		await settle(fixture);
		// Only what was turned here is sent: b3, switched off and used here, stays as it is.
		expect(locations.save.mock.calls).toEqual([
			['loc_b', expect.objectContaining({ name: 'Barasat', banks: { ticked: ['b2'], unticked: ['b1'] } })],
		]);
		expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([BANK_KEYS.all, ['locations']]);
		expect([notifier.showSuccess.mock.calls, navigate.mock.calls]).toEqual([
			[['location_saved']],
			[[['/setting/locations']]],
		]);
	});

	it('saves a new location and the accounts ticked with it in one request', async () => {
		const { page, locations } = await locationForm({ id: 'new' });
		page.form.update((f) => ({ ...f, name: 'Lake Mall', shortCode: 'LKM' }));
		page.tickBank('b2', true);
		await page.save();
		expect(locations.create.mock.calls).toEqual([
			[expect.objectContaining({ name: 'Lake Mall', banks: { ticked: ['b2'], unticked: [] } })],
		]);
	});

	it('keeps what was typed and ticked when an account is refused, says why, and sends both again', async () => {
		const save = vi.fn((_id: string, _body: unknown) => of({ id: 'loc_b' }));
		save.mockReturnValueOnce(throwError(() => refusedStep('bank_account_not_found')) as never);
		const { page, notifier, navigate } = await locationForm({ gateway: { save } });
		page.set('phone', '033 4000 1234');
		page.tickBank('b2', true);
		await page.save();
		expect(notifier.showError.mock.calls).toEqual([['That bank account no longer exists.']]);
		expect([page.ticked(), page.form().phone, navigate.mock.calls.length]).toEqual([
			['b1', 'b2'],
			'033 4000 1234',
			0,
		]);
		await page.save();
		const sent = {
			phone: '033 4000 1234',
			expectedUpdatedAt: '2026-11-20T00:00:00.000Z',
			banks: { ticked: ['b2'], unticked: [] },
		};
		expect(save.mock.calls).toEqual(Array(2).fill(['loc_b', expect.objectContaining(sent)]));
		expect(navigate).toHaveBeenCalledOnce();
	});

	it('greys the ticks, with the reason, for somebody who does not work at the location', async () => {
		const here = { id: 'loc_b', name: 'Barasat', shortCode: 'BRS' };
		const pressed = async (id: string | null, chip: object) => {
			const { fixture, page, tick } = await locationForm({ id, gateway: { chip: () => of(chip) } });
			tick('b2')?.click();
			await settle(fixture);
			const box = tick('b2')?.closest('[aria-disabled]');
			return [box?.getAttribute('title') ?? null, tick('b2')?.checked, page.bankTicks()];
		};
		const greyed = ['location_problem_location_out_of_scope', false, {}];
		const turned = [null, true, { b2: true }];
		expect(await pressed('loc_b', { choices: [here], maySeeAll: false })).toEqual(turned);
		expect(await pressed('loc_b', { choices: [{ ...here, id: 'loc_g' }], maySeeAll: false })).toEqual(greyed);
		// Nobody works at a new location yet but somebody who works at every one.
		expect(await pressed(null, { choices: [here], maySeeAll: false })).toEqual(greyed);
		expect(await pressed(null, { choices: [here], maySeeAll: true })).toEqual(turned);
	});

	it('sends no accounts when no tick changed, or for someone who may not change them', async () => {
		const untouched = await locationForm();
		await untouched.page.save();
		expect(untouched.locations.save.mock.calls[0]?.[1]).not.toHaveProperty('banks');
		expect(untouched.invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([['locations']]);
		const other = await locationForm({ permissions: ['setting.index', 'location.edit'] });
		other.page.tickBank('b1', true);
		await other.page.save();
		expect(other.page.bankTicks()).toEqual({ b1: true });
		expect(other.locations.save.mock.calls[0]?.[1]).not.toHaveProperty('banks');
	});
});

describe('a location’s refusals in words (B8)', () => {
	it('lists everything still open there, names who still works a shift, and words any other refusal', async () => {
		const { page } = await locationForm();
		expect(page.problemText(refusedStep('in_use', { cash_sheet: 1, stock: 12 }), 'location_save_failed')).toBe(
			'Still open here: 1 cash sheet, 12 items in stock',
		);
		expect(
			page.problemText(
				refusedStep('shift_in_use', { shift: 'S1', people: 'Priya Sen, Amit Das' }),
				'location_save_failed',
			),
		).toBe('Shift S1 is still worked by Priya Sen, Amit Das');
		expect(page.problemText(refusedStep('short_code_taken'), 'location_save_failed')).toBe(
			'That short code is taken',
		);
		expect([
			page.problemText(refusedStep('boom', {}, 'boom_code'), 'location_save_failed'),
			page.problemText(new Error('offline'), 'location_save_failed'),
		]).toEqual(['Could not save', 'Could not save']);
	});

	it('says why a save was refused', async () => {
		const { page, notifier } = await locationForm({
			gateway: {
				save: vi.fn(() => throwError(() => refusedStep('shift_in_use', { shift: 'S1', people: 'Priya Sen' }))),
			},
		});
		page.tickBank('b2', true);
		await page.save();
		expect([notifier.showError.mock.calls, page.saving()]).toEqual([
			[['Shift S1 is still worked by Priya Sen']],
			false,
		]);
	});

	it('keeps a location on when switching it off is refused, and says what is still open there', async () => {
		const setActive = vi.fn(() => throwError(() => refusedStep('in_use', { stock: 3 })));
		const { fixture, notifier, invalidate } = await locationForm({ gateway: { setActive } });
		invalidate.mockClear();
		(fixture.nativeElement.querySelector('#location_toggle_active') as HTMLButtonElement).click();
		await settle(fixture);
		expect([setActive.mock.calls, notifier.showError.mock.calls, invalidate.mock.calls]).toEqual([
			[['loc_b', false]],
			[['Still open here: 3 items in stock']],
			[],
		]);
	});
});

describe('a location’s cash limit (B4)', () => {
	it('keeps the limit typed, never below nothing, and no limit when emptied', async () => {
		const { fixture, page, el } = await locationForm();
		const limit = el.querySelector('#location_cash_limit') as HTMLInputElement;
		const enter = async (value: string) => {
			limit.value = value;
			limit.dispatchEvent(new Event('input'));
			await settle(fixture);
		};
		expect([page.form().cashLimitINR, limit.value, limit.disabled]).toEqual([undefined, '', false]);
		await enter('25000');
		expect(page.form().cashLimitINR).toBe(25_000);
		await enter('-10');
		expect(page.form().cashLimitINR).toBe(0);
		await enter('');
		expect(page.form().cashLimitINR).toBeNull();
		page.setCashLimit('');
		expect(page.form().cashLimitINR).toBeNull();
		page.setCashLimit('lots');
		expect(page.form().cashLimitINR).toBe(0);
		page.setCashLimit('1200.5');
		expect(page.form().cashLimitINR).toBe(1_200.5);
	});

	it('asks who is told only once there is a limit, the location’s accountants first unless picked otherwise', async () => {
		const { fixture, page, el } = await locationForm();
		const tell = el.querySelector('#location_cash_tell') as HTMLSelectElement;
		expect([tell.disabled, tell.value, [...tell.options].map((o) => [o.value, o.textContent?.trim()])]).toEqual([
			true,
			'location_first',
			[
				['location_first', 'location_cash_tell_location_first'],
				['business', 'location_cash_tell_business'],
			],
		]);
		page.setCashLimit(null);
		await settle(fixture);
		expect(tell.disabled).toBe(true);
		page.setCashLimit(10_000);
		await settle(fixture);
		expect(tell.disabled).toBe(false);
		tell.value = 'business';
		tell.dispatchEvent(new Event('change'));
		await settle(fixture);
		expect(page.form().cashLimitTell).toBe('business');
	});

	it('shows a saved limit and who is told, and lets only someone who may edit change them', async () => {
		const saved = { list: vi.fn(() => of([place({ cashLimitINR: 50_000, cashLimitTell: 'business' })])) };
		const editor = await locationForm({ gateway: saved });
		const shown = (el: HTMLElement) =>
			['#location_cash_limit', '#location_cash_tell'].map((id) => {
				const box = el.querySelector(id) as HTMLInputElement;
				return [box.value, box.disabled];
			});
		expect(shown(editor.el)).toEqual([
			['50000', false],
			['business', false],
		]);
		const reader = await locationForm({ gateway: saved, permissions: ['setting.index'] });
		expect(shown(reader.el)).toEqual([
			['50000', true],
			['business', true],
		]);
	});
});

describe('the locations list flags a location without a bank account (B7)', () => {
	it('marks only the locations that still need one', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				LocationsListPage,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideRouter([]),
				// The signatures a location's documents may stamp (locations brief §9b), read without the network.
				{ provide: DocumentFormatService, useValue: { signatures: () => of({ signatures: [] }) } },
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{
					provide: LocationsGateway,
					useValue: {
						list: vi.fn(() =>
							of([
								place({ id: 'loc_l', name: 'Lake Mall', needsBank: true }),
								place(),
								place({ id: 'loc_x', needsBank: undefined }),
							]),
						),
					},
				},
				{ provide: CompanyGateway, useValue: { registrations: () => of([]) } },
				{ provide: AuthStore, useValue: { permissions: signal(['setting.index']) } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			],
		});
		const fixture = TestBed.createComponent(LocationsListPage);
		fixture.detectChanges();
		await settle(fixture);
		const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')];
		expect(
			rows.map((row) => [...row.querySelectorAll('.badge.bg-danger')].map((b) => b.textContent?.trim())),
		).toEqual([['location_needs_bank'], [], []]);
	});
});
