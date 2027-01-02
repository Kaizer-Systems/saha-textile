import { HttpErrorResponse } from '@angular/common/http';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { namesKnown } from '@core/picks/pick-names.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { ZonesGateway } from '@core/zones/zones.gateway';
import { CategoryService } from '@data-access/services/category.service';
import { ProductService } from '@data-access/services/product.service';
import { CouponBuilder } from '@features/coupon/coupon-builder';
import { CouponList } from '@features/coupon/coupon-list';
import { ZoneEditor } from '@features/zone/zone-editor';
import { ZoneList } from '@features/zone/zone-list';

import { BusinessForm } from './business-form';
import { BusinessPage } from './business-page';
import { BusinessStandingPopup } from './business-standing-popup';

import type { OwnAddressBook } from '@features/customer/form-customer/customer-address-popup';

vi.mock('@features/purchasing/shared/popups', () => ({ askConfirm: async () => true }));

/** A refused step on the pages of price zones, coupons and businesses says why, in the page's language. */

const settle = async () => {
	for (let i = 0; i < 8; i++) await Promise.resolve();
};
const products: [typeof ProductService, object] = [ProductService, { getCatalogProducts: () => of({ items: [] }) }];

/** The answer for a record that nobody has: the form says so in its place, in the words of `<app-record-missing>`. */
const nobodyHas = new HttpErrorResponse({ status: 404 });

describe.each(['en', 'bn'] as const)('a refused step on the order set-up pages, in %s', (lang) => {
	const setup = (code: string, params?: Record<string, unknown>) => said(lang, `setup_problem_${code}`, params);

	it('price zones: opening one, trying its rules, saving, going live and deleting', async () => {
		const editor = (refusal: object, id: string | null = 'zone_1') =>
			refusedScreen(ZoneEditor, lang, refusal, {
				gateways: [[ZonesGateway], products as never, [CategoryService]],
				providers: [namesKnown()],
				permissions: ['price_zone.edit', 'price_zone.create'],
				id,
			});
		const gone = editor(nobodyHas);
		await settle();
		expect([gone.page.opened.missing(), gone.page.error()]).toEqual([true, null]);

		const cost = editor(refusedStep('cost_permission_needed'), null);
		cost.page.tryItems.set([{ productId: 'p1', label: 'Silk', quantity: 1 }]);
		await cost.page.tryIt();
		expect(cost.notices).toEqual([setup('cost_permission_needed')]);

		const wrong = refusedStep('zone_rule_problems', { rule: 'r1', problem: 'value_missing', mistakes: 1 });
		const { page } = editor(wrong, null);
		page.name.set('Wholesale');
		page.code.set('WHOLESALE');
		expect(await page.save()).toBeNull();
		expect(page.error()).toBe(setup('zone_rule_problems', { mistakes: 1 }));
		expect(page.problems().get('r1')).toEqual(['value_missing']);

		const live = editor(refusedStep('zone_system'));
		live.page.zone.set({ id: 'zone_1', system: true, revision: 1 } as never);
		await live.page.setStatus('live');
		expect(live.page.error()).toBe(setup('zone_system'));

		const list = refusedScreen(ZoneList, lang, refusedStep('zone_in_use', { businesses: 2 }), {
			gateways: [[ZonesGateway]],
		});
		await list.page.remove({ id: 'zone_1', name: 'Wholesale' } as never);
		expect(list.notices).toEqual([setup('zone_in_use', { businesses: 2 })]);
	});

	it('coupons: opening one, trying it, saving, switching and deleting', async () => {
		const builder = (refusal: object, id: string | null = 'cpn_1') =>
			refusedScreen(CouponBuilder, lang, refusal, {
				gateways: [[CouponsGateway], [OrdersGateway], products as never, [CategoryService]],
				id,
			});
		const gone = builder(nobodyHas);
		await settle();
		expect([gone.page.opened.missing(), gone.page.error()]).toEqual([true, null]);

		const lost = builder(refusedStep('product_variant_missing'), null);
		lost.page.tryItems.set([{ productId: 'p1', label: 'Silk', quantity: 1 }]);
		await lost.page.tryIt();
		expect(lost.notices).toEqual([setup('product_variant_missing')]);

		const save = async (refusal: object) => {
			const { page } = builder(refusal, null);
			page.patch({ code: 'WELCOME5', title: 'Welcome' });
			await page.save(true);
			return page.error();
		};
		expect(await save(refusedStep('coupon_code_taken', { code: 'WELCOME5' }))).toBe(
			setup('coupon_code_taken', { code: 'WELCOME5' }),
		);
		expect(await save(refusedStep('welcome_coupon_taken'))).toBe(said(lang, 'cpn_problem_welcome_coupon_taken'));
		// A request check sends its code as the message.
		const checked = {
			error: { error: { issues: [{ path: ['onlyForOffersBy'], message: 'offers_not_for_businesses' }] } },
		};
		expect(await save(checked)).toBe(said(lang, 'cpn_problem_offers_not_for_businesses'));

		const list = refusedScreen(CouponList, lang, refusedStep('coupon_not_found'), { gateways: [[CouponsGateway]] });
		list.page.onAction({ actionToPerform: 'status', data: { id: 'cpn_1', status: 1 } } as never);
		await settle();
		list.page.onAction({ actionToPerform: 'deleteAll', data: ['cpn_1'] } as never);
		await settle();
		expect(list.notices).toEqual([setup('coupon_not_found'), setup('coupon_not_found')]);
	});

	it('a business: opening it, its save, its addresses, its standing and a paper of its account', async () => {
		const gateways = (answers: object = {}) =>
			[
				[BusinessesGateway, answers],
				[PurchasingGateway, { states: () => of([]) }],
				[StockGateway],
				[ZonesGateway],
				[LedgerGateway],
				[ExpenseBillsGateway],
				[PartyOpeningsGateway],
			] as never;
		const told: string[] = [];
		const start = async ({ own }: { own: OwnAddressBook }) =>
			told.push(await own.save({ isDefault: true } as never).then(() => '', own.said));
		const popup = { componentInstance: { start }, result: Promise.resolve(null) };
		const read = {
			...{ id: 'biz_1', legalName: 'Roy', registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' } },
			...{ roles: { supplier: false }, contacts: [], setOff: { mode: 'never' }, addresses: [], revision: 2 },
		};
		const form = (refusal: object, id: string | null = 'biz_1', answers: object = {}) =>
			refusedScreen(BusinessForm, lang, refusal, {
				gateways: gateways(answers),
				providers: [{ provide: NgbModal, useValue: { open: () => popup } }],
				id,
			});
		const gone = form(refusedStep('business_not_found'));
		await settle();
		expect(gone.notices).toEqual([setup('business_not_found')]);

		// The address book of a business is an order's: its own words.
		const refusal = refusedStep('country_not_offered', { country: 'France', countryCode: 'FR' });
		const abroad = form(refusal, 'biz_1', { get: () => of(read) });
		await settle();
		await abroad.page.openAddress();
		await abroad.page.removeAddress({ id: 'adr_1', label: 'Shop' } as never);
		// The window says it itself and stays open; a removal has no window.
		expect(told).toEqual(abroad.notices);
		expect(abroad.notices).toHaveLength(1);
		expect(abroad.notices[0]).toContain(lang === 'en' ? 'France' : 'ফ্রান্স');

		const taken = form(refusedStep('gstin_invalid', {}, 'In English', 'gstin'), null);
		taken.page.form.patchValue({
			kind: 'unregistered',
			legalName: 'Roy',
			stateCode: '19',
			line: '1 Road',
			pin: '700001',
		});
		await taken.page.save();
		const invalid = said(lang, 'pur_problem_gstin_invalid');
		expect([taken.page.serverErrors(), taken.notices]).toEqual([{ gstin: invalid }, [invalid]]);

		const standing = refusedScreen(BusinessStandingPopup, lang, refusedStep('not_a_customer'), {
			gateways: gateways(),
		});
		standing.page.start({ id: 'biz_1', roles: { customer: { standing: 'active' } } } as never);
		standing.page.standing.set('blocked');
		standing.page.reason.set('Cheques bounced twice');
		await standing.page.save();
		expect(standing.page.error()).toBe(setup('not_a_customer'));

		const paper = refusedScreen(BusinessPage, lang, refusedStep('document_not_printable'), {
			gateways: gateways(),
		});
		await paper.page.printDocument({ documentId: 'ord_1' } as never);
		const down = refusedScreen(BusinessPage, lang, { status: 0 }, { gateways: gateways() });
		await down.page.printDocument({ documentId: 'ord_1' } as never);
		expect([paper.notices, down.notices]).toEqual([
			[setup('document_not_printable')],
			[said(lang, 'print_failed')],
		]);
	});
});
