import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Business, type BusinessWrite } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { asyncScheduler, of, scheduled } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';

import { BusinessForm } from './business-form';

/**
 * A saved business's contacts on its form: each row shows the contact it stands for, and what is typed in a row is
 * what Save sends for that contact. The form is drawn with its own template, and the business comes after the first
 * drawing, as it does from the server.
 */

const nandini = {
	id: 'bct_1',
	name: 'Nandini Bose',
	email: 'nandini@bose.test',
	mobile: { countryCallingCode: '91', number: '9830012345' },
	isAccounts: true,
};
const rafiq = { id: 'bct_2', name: 'Rafiq Ali', email: null, mobile: null, isAccounts: false };

async function savedBusinessForm(contacts: unknown[]) {
	const business = Business.parse({
		id: 'biz_1',
		legalName: 'Bose Boutique LLP',
		tradeName: 'Bose Boutique',
		businessType: 'llp',
		kind: 'unregistered',
		gstin: null,
		pan: null,
		stateCode: '19',
		stateName: 'West Bengal',
		registeredAddress: { line: '12 Gariahat Road', city: 'Kolkata', pin: '700019' },
		contacts,
		roles: { supplier: false, customer: { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 30 } },
		setOff: { mode: 'never' },
		notes: null,
		active: true,
		revision: 3,
		createdAt: '2026-12-01T05:30:00.000Z',
		updatedAt: '2026-12-01T05:30:00.000Z',
	});
	const save = vi.fn((_id: string, _body: BusinessWrite) => of(business));
	TestBed.configureTestingModule({
		imports: [
			BusinessForm,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([{ path: '**', children: [] }]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: BusinessesGateway,
				useValue: { zones: () => of([]), get: () => scheduled([business], asyncScheduler), save },
			},
			{
				provide: PurchasingGateway,
				useValue: { states: () => of([{ code: '19', name: 'West Bengal' }]), checkGstin: () => of(null) },
			},
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{
				provide: DetailChanges,
				useValue: {
					save: async (_asked: unknown, write: (change: null) => Promise<unknown>) => ({
						saved: await write(null),
						change: null,
					}),
				},
			},
			{ provide: AuthStore, useValue: { permissions: signal(['business.edit']) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'biz_1' }) } } },
		],
	});
	const fixture = TestBed.createComponent(BusinessForm);
	fixture.detectChanges();
	await vi.waitFor(() => expect(fixture.componentInstance.form.controls.legalName.value).toBe('Bose Boutique LLP'));
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const names = () => [...root.querySelectorAll<HTMLInputElement>('[id^="biz_contact_"]')];
	return {
		root,
		shown: () => names().map((box) => box.value),
		type: (row: number, name: string) => {
			names()[row].value = name;
			names()[row].dispatchEvent(new Event('input'));
		},
		add: () => {
			[...root.querySelectorAll<HTMLAnchorElement>('a.fw-bold')]
				.find((link) => link.textContent?.includes('biz_add_contact'))
				?.click();
			fixture.detectChanges();
		},
		remove: (row: number) => {
			root.querySelectorAll<HTMLButtonElement>('button[title="biz_remove_contact"]')[row].click();
			fixture.detectChanges();
		},
		sent: async () => {
			await fixture.componentInstance.save();
			return save.mock.calls[0][1].contacts;
		},
	};
}

describe('the contacts of a saved business', () => {
	it('shows the saved contact, whole, in the row that stood there before the business was read', async () => {
		const form = await savedBusinessForm([nandini]);
		expect(form.shown()).toEqual(['Nandini Bose']);
		const boxes = [...form.root.querySelectorAll<HTMLInputElement>('[formArrayName="contacts"] input')];
		expect(boxes.map((box) => box.value)).toEqual(['Nandini Bose', 'nandini@bose.test', '91', '9830012345']);
	});

	it('sends what was typed over the saved contact, and the rest of it as saved', async () => {
		const form = await savedBusinessForm([nandini]);
		form.type(0, 'Nandini Sen');
		expect(await form.sent()).toEqual([{ ...nandini, role: '', name: 'Nandini Sen' }]);
	});

	it('sends the saved contacts unchanged when nobody touched them', async () => {
		const form = await savedBusinessForm([nandini, rafiq]);
		expect(await form.sent()).toEqual([
			{ ...nandini, role: '' },
			{ ...rafiq, role: '' },
		]);
	});

	it('leaves the other contact on the screen when the first is removed, and what is typed there is its own', async () => {
		const form = await savedBusinessForm([nandini, rafiq]);
		expect(form.shown()).toEqual(['Nandini Bose', 'Rafiq Ali']);
		form.remove(0);
		expect(form.shown()).toEqual(['Rafiq Ali']);
		form.type(0, 'Rafiq Mondal');
		expect(await form.sent()).toEqual([{ ...rafiq, role: '', name: 'Rafiq Mondal' }]);
	});

	it('keeps the saved contact when a second one is added, and a row taken away is the row that was pressed', async () => {
		const form = await savedBusinessForm([nandini]);
		form.add();
		form.type(1, 'Priya Sen');
		form.add();
		form.type(2, 'Typed By Mistake');
		form.remove(2);
		expect(form.shown()).toEqual(['Nandini Bose', 'Priya Sen']);
		expect(await form.sent()).toEqual([
			{ ...nandini, role: '' },
			{ name: 'Priya Sen', role: '', email: null, mobile: null, isAccounts: false },
		]);
	});
});
