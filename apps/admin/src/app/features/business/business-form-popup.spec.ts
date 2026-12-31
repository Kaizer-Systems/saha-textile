import { HttpContext } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BusinessForm } from './business-form';
import { BusinessFormPopup } from './business-form-popup';

import type { Business } from '@saha-textile/contracts';

/**
 * "+ Add business" as a pop-up on the order screen (owner, 23 Dec 2026: "save it first. add a business is allowed as a
 * popup by clicking on that button in the same screen without leaving the order screen"): the business form as it is,
 * which in the pop-up hands the saved business back and never leaves the screen.
 */

vi.mock('@core/business/businesses.gateway', async (original) => ({
	...(await original<typeof import('@core/business/businesses.gateway')>()),
	injectZoneChoicesQuery: () => ({ data: () => [] }),
	injectSetOffSwitchQuery: () => ({ data: () => ({ on: false }) }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectShopDetailsQuery: () => ({ data: () => ({ homeStateCode: '19' }) }),
}));

const SAVED = { id: 'biz_new', legalName: 'Nandini Boutique LLP', roles: { customer: {} } } as unknown as Business;

function setup() {
	const gateway = { save: vi.fn(() => of(SAVED)), addAddress: vi.fn() };
	const router = { navigate: vi.fn() };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: BusinessesGateway, useValue: gateway },
			{
				provide: PurchasingGateway,
				useValue: { states: () => of([{ code: '19', name: 'West Bengal' }]), checkGstin: vi.fn() },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: AuthStore, useValue: { permissions: () => [] } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) } } },
		],
	});
	return { gateway, router, notifier, modal };
}

describe('the business form in a pop-up', () => {
	it('hands the saved business back and closes on Cancel, never leaving the screen', async () => {
		const { gateway, router, notifier } = setup();
		TestBed.overrideComponent(BusinessForm, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(BusinessForm);
		fixture.componentRef.setInput('inPopup', true);
		fixture.detectChanges();
		const form = fixture.componentInstance;
		const saved = vi.fn();
		const cancelled = vi.fn();
		form.saved.subscribe(saved);
		form.cancelled.subscribe(cancelled);
		form.form.patchValue({
			legalName: 'Nandini Boutique LLP',
			line: '9 Park St',
			pin: '700016',
			kind: 'unregistered',
		});
		await form.save();
		expect(gateway.save).toHaveBeenCalledWith(
			null,
			expect.objectContaining({ legalName: 'Nandini Boutique LLP' }),
			expect.any(HttpContext),
		);
		expect(notifier.showSuccess).toHaveBeenCalled();
		expect(saved).toHaveBeenCalledWith(SAVED);
		form.cancel();
		expect(cancelled).toHaveBeenCalledTimes(1);
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('shows the form without the page around it', () => {
		setup();
		const fixture = TestBed.createComponent(BusinessForm);
		fixture.componentRef.setInput('inPopup', true);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('app-page-wrapper')).toBeNull();
		expect(el.querySelector('#biz_legal_name')).not.toBeNull();
		const page = TestBed.createComponent(BusinessForm);
		page.detectChanges();
		expect((page.nativeElement as HTMLElement).querySelector('app-page-wrapper')).not.toBeNull();
	});
});

describe('the Add business pop-up', () => {
	it('closes with the business saved, and with nothing on Cancel or ×', () => {
		const { modal } = setup();
		TestBed.overrideComponent(BusinessForm, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(BusinessFormPopup);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('#business_form_popup_title')?.textContent?.trim()).toBe('biz_add_business');
		const form = fixture.debugElement.query(By.directive(BusinessForm)).componentInstance as BusinessForm;
		expect(form.inPopup()).toBe(true);
		form.saved.emit(SAVED);
		expect(modal.close).toHaveBeenCalledWith(SAVED);
		form.cancelled.emit();
		(el.querySelector('#business_form_popup_close') as HTMLElement).click();
		expect(modal.dismiss).toHaveBeenCalledTimes(2);
	});
});
