import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BusinessForm } from './business-form';

/**
 * Names and addresses start each word with a capital when left (brief 26 B10), on the business form: the legal
 * name, the trade name, each contact’s name, the billing address line and its city. The PIN code and a contact’s
 * email are left as typed. NC (owner, 5 Dec 2026): the address line and the city keep their linking words small.
 */

function businessForm() {
	TestBed.resetTestingModule();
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
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: BusinessesGateway, useValue: { zones: vi.fn(() => of([])) } },
			{
				provide: PurchasingGateway,
				useValue: { states: () => of([{ code: '19', name: 'West Bengal' }]), checkGstin: () => of(null) },
			},
			// Settings › Shop details (the home State, audit MC-05): not read without Settings access.
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['business.edit']) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) } } },
		],
	});
	const fixture = TestBed.createComponent(BusinessForm);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance };
}

const typeAndLeave = (box: HTMLInputElement, value: string) => {
	box.value = value;
	box.dispatchEvent(new Event('input'));
	box.dispatchEvent(new Event('blur'));
	return box.value;
};

describe('the business form on leaving a field (B10)', () => {
	it('capitalises the legal name, the billing address line and the city, keeping the rest of each word', () => {
		const { fixture, page } = businessForm();
		const control = (name: string) =>
			fixture.nativeElement.querySelector(`input[formControlName="${name}"]`) as HTMLInputElement;
		expect([
			typeAndLeave(control('legalName'), 'bose textiles pvt ltd'),
			typeAndLeave(control('line'), '22 b.b. ganguly street, opposite the bank'),
			typeAndLeave(control('city'), 'kolkata'),
		]).toEqual(['Bose Textiles Pvt Ltd', '22 B.B. Ganguly Street, opposite the Bank', 'Kolkata']);
		expect(page.form.getRawValue()).toMatchObject({
			legalName: 'Bose Textiles Pvt Ltd',
			line: '22 B.B. Ganguly Street, opposite the Bank',
			city: 'Kolkata',
		});
		expect(typeAndLeave(control('legalName'), 'IIT kharagpur traders')).toBe('IIT Kharagpur Traders');
	});

	it('capitalises the trade name and each contact’s name, and leaves a contact’s email as typed', () => {
		const { fixture, page } = businessForm();
		const find = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLInputElement;
		// Add contact, the link under the contacts.
		const add = [...fixture.nativeElement.querySelectorAll('a.fw-bold')].find((link) =>
			link.textContent?.includes('biz_add_contact'),
		) as HTMLAnchorElement;
		add.click();
		fixture.detectChanges();
		expect([
			typeAndLeave(find('#biz_trade_name'), 'bose boutique'),
			typeAndLeave(find('#biz_contact_0'), 'priya sen'),
			typeAndLeave(find('#biz_contact_1'), 'rafiq ali'),
			typeAndLeave(find('input[formControlName="email"]'), 'accounts@bose.test'),
		]).toEqual(['Bose Boutique', 'Priya Sen', 'Rafiq Ali', 'accounts@bose.test']);
		expect(page.form.getRawValue()).toMatchObject({
			tradeName: 'Bose Boutique',
			contacts: [
				{ name: 'Priya Sen', email: 'accounts@bose.test' },
				{ name: 'Rafiq Ali', email: '' },
			],
		});
	});

	it('leaves the PIN code as typed', () => {
		const { fixture, page } = businessForm();
		const pin = fixture.nativeElement.querySelector('input[formControlName="pin"]') as HTMLInputElement;
		expect(typeAndLeave(pin, '700012')).toBe('700012');
		expect(page.form.controls.pin.value).toBe('700012');
	});
});
