// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';

import { BankFormPage, bankInUseKeys, bankProblemKey } from './bank-form';

/**
 * A bank account's "Used at" (brief 26 B6) and why it can't be switched off (B8): it is used at any number of
 * locations, its own vouchers book at the first; a refusal lists every reason that remains.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const PLACES = [
	{ id: 'loc_bar', name: 'Barasat', active: true },
	{ id: 'loc_old', name: 'Old godown', active: false },
	{ id: 'loc_gar', name: 'Gariahat', active: true },
];

async function bankForm(gateway: Record<string, unknown> = {}, places: unknown = PLACES) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			BankFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: BanksGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of(places ?? undefined)) } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap({})), snapshot: { paramMap: convertToParamMap({}) } },
			},
		],
	});
	TestBed.overrideComponent(BankFormPage, {
		remove: { imports: [AdvancedDropdown] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(BankFormPage);
	fixture.detectChanges();
	await settle(fixture);
	return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

/** Everything an account must have before Save is offered. */
const fillIn = (page: BankFormPage) => {
	page.set('ifsc', 'HDFC0001234');
	page.set('bankName', 'HDFC Bank');
	page.set('holder', 'K.R. Marketing');
	page.set('number', '50200012344821');
	page.set('shortName', 'HDFC main');
};

describe('a bank account’s refusals in words (B6–B8)', () => {
	it('names each reason an account can’t be switched off, and nothing for any other refusal', () => {
		expect(bankInUseKeys('bank_account_in_use:linked,lands,claims')).toEqual([
			'bank_in_use_linked',
			'bank_in_use_lands',
			'bank_in_use_claims',
		]);
		expect([bankInUseKeys('bank_account_exists'), bankInUseKeys('')]).toEqual([[], []]);
	});

	it('words a transfer to the same account, a switched-off account and an unknown location', () => {
		expect(['bank_transfer_same_account', 'bank_account_off', 'location_unknown'].map(bankProblemKey)).toEqual([
			'bank_problem_bank_transfer_same_account',
			'bank_problem_bank_account_off',
			'bank_problem_location_unknown',
		]);
	});

	it('words an entry that was changed while its line was being matched', () => {
		expect(bankProblemKey('bank_entry_changed')).toBe('bank_problem_bank_entry_changed');
	});
});

describe('Used at (B6)', () => {
	it('offers only the locations still in use, by name, to the search', async () => {
		const { fixture, page } = await bankForm();
		expect(page.placeOptions()).toEqual([
			{ id: 'loc_bar', name: 'Barasat' },
			{ id: 'loc_gar', name: 'Gariahat' },
		]);
		const search = fixture.debugElement.query(By.css('app-advanced-dropdown'));
		expect([search.properties['options'], search.properties['selectedOption']]).toEqual([page.placeOptions(), []]);
		const none = await bankForm({}, null);
		expect(none.page.placeOptions()).toEqual([]);
	});

	it('keeps the places picked, booking its own vouchers at the first, and keeps that place when none is left', async () => {
		const { fixture, page } = await bankForm();
		fixture.debugElement
			.query(By.css('app-advanced-dropdown'))
			.triggerEventHandler('selectedItem', ['loc_gar', 'loc_bar']);
		expect([page.form().locationIds, page.form().locationId]).toEqual([['loc_gar', 'loc_bar'], 'loc_gar']);
		fixture.detectChanges();
		expect(fixture.debugElement.query(By.css('app-advanced-dropdown')).properties['selectedOption']).toEqual([
			'loc_gar',
			'loc_bar',
		]);
		page.pickPlaces([]);
		expect([page.form().locationIds, page.form().locationId]).toEqual([[], 'loc_gar']);
		// Ids from the search come back as they were given; they are kept as text.
		page.pickPlaces([7]);
		expect([page.form().locationIds, page.form().locationId]).toEqual([['7'], '7']);
	});
});

describe('switching off an account still in use (B8)', () => {
	it('lists every reason under the refusal, and clears them on the next try', async () => {
		const answers = [
			throwError(() => ({ error: { message: 'bank_account_in_use:linked,lands' } })),
			throwError(() => ({ error: { message: 'bank_account_off' } })),
		];
		const add = vi.fn(() => answers.shift());
		const { fixture, page, el } = await bankForm({ add });
		fillIn(page);
		page.set('active', false);
		await page.save();
		fixture.detectChanges();
		expect([page.problem(), page.inUse(), page.busy()]).toEqual([
			{ key: 'bank_problem_in_use', params: {} },
			['bank_in_use_linked', 'bank_in_use_lands'],
			false,
		]);
		const alert = el.querySelector('.alert-danger') as HTMLElement;
		expect(alert.textContent).toContain('bank_problem_in_use');
		expect([...alert.querySelectorAll('li')].map((li) => li.textContent?.trim())).toEqual([
			'bank_in_use_linked',
			'bank_in_use_lands',
		]);
		await page.save();
		fixture.detectChanges();
		expect([page.problem(), page.inUse()]).toEqual([{ key: 'bank_problem_bank_account_off', params: {} }, []]);
		expect(el.querySelector('.alert-danger ul')).toBeNull();
	});
});
