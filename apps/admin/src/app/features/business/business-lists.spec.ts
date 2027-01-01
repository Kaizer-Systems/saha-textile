import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, chosenIn, isOff, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { BusinessForm } from './business-form';

import type { Business } from '@saha-textile/contracts';

/** The business form's lists: what they offer, and that one whose rows are read late never changes what is saved. */

const SAVED = {
	id: 'biz_1',
	legalName: 'Roy Textiles LLP',
	tradeName: 'Roy Textiles',
	businessType: 'llp',
	gstin: null,
	pan: null,
	stateCode: '27',
	registeredAddress: { line: '1 College Street', city: 'Mumbai', pin: '400001' },
	contacts: [],
	roles: { customer: { zoneId: 'zone_w', creditLimitINR: 0, creditDays: 30, standing: 'blocked' }, supplier: false },
	kind: 'unregistered',
	setOff: { mode: 'never' },
	addresses: [],
	notes: null,
	active: true,
	revision: 4,
} as unknown as Business;

async function form(permissions = ['business.edit', 'business.assign']) {
	const states = new Subject<Array<{ code: string; name: string }>>();
	const zones = new Subject<unknown[]>();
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
			{
				provide: BusinessesGateway,
				useValue: { get: () => of(SAVED), zones: () => zones, setOffSwitch: () => of({ on: false }) },
			},
			{ provide: PurchasingGateway, useValue: { states: () => states, checkGstin: () => of(null) } },
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'biz_1' }) } } },
		],
	});
	const fixture = TestBed.createComponent(BusinessForm);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done));
		}
	};
	await settle();
	const list = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`#${id}`);
	return { page: fixture.componentInstance, list, settle, states, zones };
}

describe('the business form’s lists', () => {
	it('keep the saved State and zone while their rows are read, and show them once they are', async () => {
		const { page, list, settle, states, zones } = await form();
		expect([page.form.controls.stateCode.value, page.form.controls.zoneId.value]).toEqual(['27', 'zone_w']);
		expect(chosenIn(list('biz_state'))).toBeUndefined();
		// Until the zones are read the list holds the business's own, under the everyday words.
		expect(optionsOf(list('biz_zone'))).toEqual([
			{ value: 'zone_w', textContent: 'en.biz_zone_retail', disabled: false },
		]);

		states.next([
			{ code: '19', name: 'West Bengal' },
			{ code: '27', name: 'Maharashtra' },
		]);
		zones.next([
			{ id: 'zone_w', name: 'Wholesale', system: false, status: 'draft' },
			{ id: 'zone_retail', name: 'RETAIL', system: true, status: 'live' },
		]);
		zones.complete();
		await settle();
		expect([chosenIn(list('biz_state')), chosenIn(list('biz_zone'))]).toEqual(['27', 'zone_w']);
		expect(optionsOf(list('biz_zone')).map((row) => row.textContent)).toEqual([
			'RETAIL',
			'Wholesale (en.biz_zone_not_live)',
		]);
		expect([page.form.controls.stateCode.value, page.form.controls.zoneId.value]).toEqual(['27', 'zone_w']);

		choose(list('biz_state'), '19');
		choose(list('biz_zone'), 'zone_retail');
		await settle();
		expect(page.form.getRawValue()).toMatchObject({ stateCode: '19', zoneId: 'zone_retail' });
		// A GSTIN that fixes the State turns its list off.
		page.form.controls.stateCode.disable({ emitEvent: false });
		page.gstinValue.set('19AABCR1234F1Z5');
		await settle();
		expect([isOff(list('biz_state')), chosenIn(list('biz_state'))]).toEqual([true, '19']);
	});

	it('offer each type, GST kind and standing under the form’s own names, and show the saved ones', async () => {
		const { page, list } = await form();
		expect(['biz_type', 'biz_kind', 'biz_standing_select'].map((id) => chosenIn(list(id)))).toEqual([
			'llp',
			'unregistered',
			'blocked',
		]);
		expect(optionsOf(list('biz_type'))).toHaveLength(9);
		expect(optionsOf(list('biz_kind')).map((row) => row.textContent)).toEqual([
			'en.supplier_kind_regular_long',
			'en.supplier_kind_composition_long',
			'en.supplier_kind_unregistered_long',
		]);
		expect(['biz_type', 'biz_kind', 'biz_state', 'biz_zone'].map((id) => nameOf(list(id)))).toEqual([
			'en.biz_type',
			'en.biz_gst_registration',
			'en.ord_state',
			'en.biz_zone',
		]);
		choose(list('biz_standing_select'), 'creditOnHold');
		expect(page.form.controls.standing.value).toBe('creditOnHold');
	});

	it('leave the price zone off for someone who may not change it', async () => {
		const { page, list } = await form(['business.edit']);
		expect(isOff(list('biz_zone'))).toBe(true);
		expect(page.form.controls.zoneId.value).toBe('zone_w');
	});
});
