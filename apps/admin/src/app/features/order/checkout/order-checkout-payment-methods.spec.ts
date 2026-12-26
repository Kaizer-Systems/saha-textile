import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { LISTED_KINDS, OrderCheckout, type MethodCard } from './order-checkout';

import type { AdminCheckoutQuote, PaymentMethodChoice } from '@saha-textile/contracts';

/**
 * Create order's payment step from Settings › Payment methods (brief 26 revision 9, F4; wallet brief version 3,
 * V3.1–V3.2): one card per method with its kind's icon, then the machine, QR code or bank before the reference.
 */

const quote = signal<AdminCheckoutQuote | undefined>(undefined);

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => {
		const key = () => String(options().queryKey[1]);
		return {
			data: () => (key() === 'buyer-addresses' ? [home] : quote()),
			isPending: () => false,
			isFetching: () => false,
			isError: () => false,
		};
	},
}));
vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({ data: signal({ subdivisions: [{ code: 'WB', name: 'West Bengal' }] }) }),
}));

const home = {
	id: 'addr_home',
	label: 'Home',
	isDefault: true,
	fullName: 'Kavita Iyer',
	line1: '12 Rash Behari Avenue',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700026',
	country: 'IN',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9831122334' },
};

const instrument = (id: string, off: 'no_bank' | null = null) => ({
	id,
	path: id === 'pm_plutus2' ? ['Pine Labs', 'Plutus 2'] : [id],
	places: [],
	bankAccount: true,
	off,
});
const method = (
	over: Partial<PaymentMethodChoice> & Pick<PaymentMethodChoice, 'id' | 'kind'>,
): PaymentMethodChoice => ({
	systemKey: null,
	name: { en: over.id, bn: '' },
	label: null,
	instruments: [],
	off: null,
	...over,
});
const METHODS: PaymentMethodChoice[] = [
	method({ id: 'pm_cash', kind: 'cash' }),
	method({
		id: 'pm_upi',
		kind: 'upi',
		name: { en: 'UPI', bn: 'ইউপিআই' },
		label: 'paid_to',
		instruments: [instrument('pm_upi_invoice')],
	}),
	method({ id: 'pm_paytm', kind: 'upi', name: { en: 'Paytm QR', bn: '' } }),
	method({
		id: 'pm_card',
		kind: 'card',
		name: { en: 'Card', bn: 'কার্ড' },
		label: 'machine',
		instruments: [instrument('pm_plutus2'), instrument('pm_plutus1'), instrument('pm_mswipe', 'no_bank')],
	}),
	method({
		id: 'pm_bank',
		kind: 'bankTransfer',
		label: 'into',
		instruments: [instrument('bank_hdfc'), instrument('bank_sbi')],
	}),
];

const priced = (over: Partial<AdminCheckoutQuote> = {}): AdminCheckoutQuote =>
	({
		currency: 'INR',
		lines: [{ lineId: 'l1', title: 'Blush Pink Georgette Saree', lineTotal: 6_800, problem: null }],
		coupons: [],
		couponRefusals: [],
		shipping: { chargeINR: 100, charge: 100, zone: 'domestic', trace: [], ruleSets: [], cannotShip: [] },
		totals: { goodsINR: 6_800, couponINR: 0, shippingINR: 100, totalINR: 6_900, total: 6_900 },
		gateway: 'ccavenue',
		warnings: [],
		invoiceAddress: { source: 'billing', needed: false },
		credit: null,
		methodsOff: [],
		...over,
	}) as AdminCheckoutQuote;

/** The shared picker lists this screen's kinds where the payment was taken (its own spec covers that). */
const LISTED = METHODS.filter((row) => LISTED_KINDS.includes(row.kind));
const pickOf = (row: PaymentMethodChoice | undefined, instrumentId: string | null, ready: boolean) => ({
	method: row ?? null,
	methodId: row?.id ?? null,
	instrumentId,
	ready,
});

async function render(listed: PaymentMethodChoice[] | null = LISTED, lang = 'en') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			// The API's day in India, for a payment whose card asks none.
			{ provide: DateRulesGateway, useValue: { bounds: () => of({ today: '2026-12-18' }) } },
			{ provide: OrdersGateway, useValue: { create: vi.fn() } },
			{
				provide: Router,
				useValue: { navigate: vi.fn(async () => true), navigateByUrl: vi.fn(async () => true) },
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key, getActiveLang: () => lang } },
		],
	});
	TestBed.overrideComponent(OrderCheckout, { set: { imports: [], template: '' } });
	const draft = TestBed.inject(OrderDraftStore);
	draft.clear();
	draft.setBuyer({ kind: 'person', customer: { id: 'cus_1', name: 'Kavita Iyer' } as never });
	draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
	const fixture = TestBed.createComponent(OrderCheckout);
	// What the date box of a UPI's or a card's payment holds.
	fixture.componentInstance.receivedOn.set('2026-12-18');
	fixture.detectChanges();
	await fixture.whenStable();
	fixture.componentInstance.payMethods.set(listed);
	return fixture.componentInstance;
}

const cardOf = (page: OrderCheckout, key: string) => page.methodCards().find((card) => card.key === key) as MethodCard;
const manual = (page: OrderCheckout) => (page.payment() as { payment: Record<string, unknown> }).payment;

afterEach(() => {
	quote.set(undefined);
	sessionStorage.clear();
});

describe('Create order’s payment cards from Settings › Payment methods', () => {
	it('shows one card per method of UPI, Card and Bank transfer, in their set order, named in the admin’s language', async () => {
		const page = await render();
		expect(page.methodCards().map((card) => card.key)).toEqual([
			'paymentLink',
			'pm_upi',
			'pm_paytm',
			'pm_card',
			'pm_bank',
			'cashOnDelivery',
		]);
		expect([page.cardName(cardOf(page, 'pm_upi')), page.cardName(cardOf(page, 'paymentLink'))]).toEqual([
			'UPI',
			'ord_pay_paymentLink',
		]);
		const bengali = await render(LISTED, 'bn');
		expect(bengali.locale).toBe('bn');
		expect([bengali.cardName(cardOf(bengali, 'pm_card')), bengali.cardName(cardOf(bengali, 'pm_paytm'))]).toEqual([
			'কার্ড',
			'Paytm QR',
		]);
	});

	it('takes a card on the machine picked, then the approval code, and sends both with the place', async () => {
		quote.set(priced());
		const page = await render();
		const card = cardOf(page, 'pm_card');
		page.choose(card);
		expect([page.method(), page.isChosen(card), page.isChosen(cardOf(page, 'pm_upi'))]).toEqual([
			'card',
			true,
			false,
		]);
		page.takenAt.set('loc_b');
		page.amount.set('6,900');
		page.reference.set('662104');
		page.chosen.set(pickOf(card.row, null, false));
		expect(page.canPlace()).toBe(false);
		// A pick still about another method doesn't count for this one.
		page.chosen.set(pickOf(cardOf(page, 'pm_upi').row, 'pm_upi_invoice', true));
		expect(page.canPlace()).toBe(false);
		expect(manual(page)).toMatchObject({ methodId: 'pm_card', instrumentId: null });
		page.chosen.set(pickOf(card.row, 'pm_plutus2', true));
		expect(page.canPlace()).toBe(true);
		expect(manual(page)).toMatchObject({
			method: 'card',
			reference: '662104',
			received: true,
			methodId: 'pm_card',
			instrumentId: 'pm_plutus2',
			placeLocationId: 'loc_b',
		});
		expect(page.placeWords()).toBe('ord_place_card');
		page.reference.set('');
		expect(page.canPlace()).toBe(false);
	});

	it('sends UPI’s only QR code as the picker shows it, and keeps a method with nothing inside as it is', async () => {
		const page = await render();
		const upi = cardOf(page, 'pm_upi');
		page.choose(upi);
		page.chosen.set(pickOf(upi.row, 'pm_upi_invoice', true));
		expect(manual(page)).toMatchObject({ methodId: 'pm_upi', instrumentId: 'pm_upi_invoice' });
		expect(manual(page)).not.toHaveProperty('placeLocationId');
		const paytm = cardOf(page, 'pm_paytm');
		page.choose(paytm);
		page.chosen.set(pickOf(paytm.row, null, true));
		page.takenAt.set(null);
		expect(manual(page)).toMatchObject({ methodId: 'pm_paytm', instrumentId: null, placeLocationId: null });
		page.choose(cardOf(page, 'paymentLink'));
		expect([page.pickedRow(), page.isChosen(upi)]).toEqual([null, false]);
		expect(page.payment()).toEqual({ method: 'paymentLink' });
	});

	it('greys a card by the quote’s reason first, then its own; a greyed method can’t be placed', async () => {
		const noBank = LISTED.map((row) => (row.id === 'pm_bank' ? { ...row, off: 'no_bank' as const } : row));
		quote.set(priced({ methodsOff: [{ method: 'card', reason: 'foreignCurrency' }] }));
		const page = await render(noBank);
		expect([page.cardOff(cardOf(page, 'pm_card')), page.cardOff(cardOf(page, 'pm_bank'))]).toEqual([
			'foreignCurrency',
			'no_bank',
		]);
		expect(page.cardOff(cardOf(page, 'pm_upi'))).toBeNull();
		const bank = cardOf(page, 'pm_bank');
		page.choose(bank);
		page.chosen.set(pickOf(bank.row, 'bank_hdfc', true));
		page.amount.set('6900');
		page.received.set(false);
		expect(page.canPlace()).toBe(false);
	});

	it('keeps the fixed cards, without Card, when the methods can’t be read', async () => {
		quote.set(priced());
		const page = await render(null);
		expect(page.payMethods()).toBeNull();
		expect(page.listedKinds).toBe(LISTED_KINDS);
		expect(page.methodCards().map((card) => card.key)).toEqual([
			'paymentLink',
			'upi',
			'bankTransfer',
			'cashOnDelivery',
			'keepOpen',
		]);
		page.choose(cardOf(page, 'upi'));
		expect(page.isChosen(cardOf(page, 'upi'))).toBe(true);
		page.amount.set('6900');
		page.reference.set('402112345678');
		expect(page.canPlace()).toBe(true);
		expect(manual(page)).not.toHaveProperty('methodId');
		page.takenAt.set('loc_b');
		expect(manual(page)).toMatchObject({ placeLocationId: 'loc_b' });
		expect(manual(page)).not.toHaveProperty('methodId');
	});
});
