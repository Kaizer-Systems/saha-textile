import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, signal, type TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { CustomerAddressBookGateway } from '@core/admin-customers/customer-address-book.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { Button } from '@shared/ui/button/button';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';
import { Table } from '@shared/ui/table/table';

import { FormCustomer } from './form-customer';

/**
 * Names and addresses start each word with a capital when left (brief 26 B10), on the customer form: the
 * customer's name, and the name, lines and city of the theme's add-address pop-up. The email is left as typed.
 * NC (owner, 5 Dec 2026): the address lines and the city keep their linking words small.
 */

vi.mock('@core/geo/geo.gateway', () => ({
	injectCountryList: () => () => ({ version: '', countries: [], notOffered: [] }),
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQueryClient: () => ({ invalidateQueries: vi.fn() }),
	injectMutation: () => ({ mutate: vi.fn() }),
}));
vi.mock('@data-access/queries/country.queries', () => ({
	injectCountriesQuery: () => ({ data: signal([{ id: 356, name: 'India', iso_3166_2: 'IN' }]) }),
}));
vi.mock('@data-access/queries/state.queries', () => ({ injectStatesQuery: () => ({ data: signal([]) }) }));
vi.mock('@data-access/queries/admin-customers.queries', () => ({
	injectAdminCustomerQuery: () => ({ data: signal(undefined), error: () => null }),
	injectAdminCustomerOrdersQuery: () => ({ data: signal(undefined) }),
}));

function customerForm() {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.cust-test-modal').forEach((node) => node.remove());
	TestBed.configureTestingModule({
		imports: [
			FormCustomer,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: AdminCustomersGateway, useValue: {} },
			{ provide: CustomerAddressBookGateway, useValue: { save: vi.fn(() => of({})) } },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn() } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => null } } } },
			{
				provide: NgbModal,
				useValue: {
					dismissAll: vi.fn(),
					open: vi.fn((content: TemplateRef<unknown>) => {
						const view = content.createEmbeddedView({ $implicit: { dismiss: vi.fn(), close: vi.fn() } });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'cust-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						return {};
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(FormCustomer, {
		// Select2 stays: its fields are form controls and need its value accessor.
		remove: { imports: [Button, DeleteModal, Table] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(FormCustomer);
	fixture.componentRef.setInput('type', 'create');
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance };
}

const typeAndLeave = (box: HTMLInputElement, value: string) => {
	box.value = value;
	box.dispatchEvent(new Event('input'));
	box.dispatchEvent(new Event('blur'));
	return box.value;
};

describe('the customer form on leaving a field (B10)', () => {
	it('capitalises the customer’s name, and leaves the email as typed', () => {
		const { fixture, page } = customerForm();
		const field = (name: string) =>
			fixture.nativeElement.querySelector(`input[name="${name}"]`) as HTMLInputElement;
		expect([
			typeAndLeave(field('displayName'), 'asha roy'),
			typeAndLeave(field('email'), 'asha.roy@x.test'),
		]).toEqual(['Asha Roy', 'asha.roy@x.test']);
		expect([page.form.value.displayName, page.form.value.email]).toEqual(['Asha Roy', 'asha.roy@x.test']);
	});

	it('capitalises the name, both lines and the city in the theme’s add-address pop-up, not the PIN code', () => {
		const { page } = customerForm();
		page.openThemeAddressModal();
		const field = (id: string) => document.querySelector(`.cust-test-modal #${id}`) as HTMLInputElement;
		expect([
			typeAndLeave(field('address_fullName'), 'asha roy'),
			typeAndLeave(field('address_line1'), '4 park street, next to the post office'),
			typeAndLeave(field('address_line2'), 'second floor, flat b'),
			typeAndLeave(field('address_city'), 'kolkata'),
			typeAndLeave(field('address_postalCode'), '700016'),
		]).toEqual(['Asha Roy', '4 Park Street, next to the Post Office', 'Second Floor, Flat B', 'Kolkata', '700016']);
		expect(page.addressForm.value).toMatchObject({
			fullName: 'Asha Roy',
			line1: '4 Park Street, next to the Post Office',
			line2: 'Second Floor, Flat B',
			city: 'Kolkata',
			postalCode: '700016',
		});
	});
});
