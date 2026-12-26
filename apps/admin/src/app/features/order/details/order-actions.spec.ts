import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { GeoGateway } from '@core/geo/geo.gateway';
import { ORDER_REFUSALS, saysRefusals } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderClosePopup } from './order-close-popup';
import { OrderInvoiceAddressPopup } from './order-invoice-address-popup';
import { OrderRequestPopup, rupeesPerUnit } from './order-request-popup';

import type { OpenOrderClosePreview, Order, PaymentRequestPreview } from '@saha-textile/contracts';

vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({
		data: signal({
			code: 'IN',
			subdivisions: [
				{ code: 'WB', name: 'West Bengal', gstStateCode: '19' },
				{ code: 'MH', name: 'Maharashtra', gstStateCode: '27' },
			],
		}),
	}),
}));

const confirm = vi.hoisted(() => ({ yes: true, asked: [] as unknown[] }));
vi.mock('@features/purchasing/shared/popups', () => ({
	askConfirm: async (_modals: unknown, ask: unknown) => {
		confirm.asked.push(ask);
		return confirm.yes;
	},
}));

const order = (over: Record<string, unknown> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		revision: 3,
		status: 'open',
		lines: [],
		buyer: { kind: 'person', name: 'Arjun Mehta' },
		addresses: {
			billing: {
				fullName: 'Arjun Mehta',
				line1: '22 Belsize Park',
				city: 'London',
				postalCode: 'NW3 4DU',
				country: 'GB',
				countryCode: 'GB',
				mobile: { countryCallingCode: '44', number: '7700900123' },
			},
			delivery: {
				fullName: 'Arjun Mehta',
				line1: '22 Belsize Park',
				city: 'London',
				postalCode: 'NW3 4DU',
				country: 'GB',
				countryCode: 'GB',
				mobile: { countryCallingCode: '44', number: '7700900123' },
			},
			invoice: { source: 'none', address: null, needed: true },
		},
		...over,
	}) as unknown as Order;

const preview = (over: Partial<PaymentRequestPreview> = {}): PaymentRequestPreview => ({
	dueINR: 27_700,
	amountINR: 27_700,
	currency: 'INR',
	gateway: 'ccavenue',
	amount: 27_700,
	rateFromINR: 1,
	markupPercent: 0,
	sendTo: { email: 'nandita@example.test', mobile: '+91 9830012345' },
	smsReachable: true,
	gatewaySms: true,
	validDays: 7,
	foreignLinkHours: 24,
	problem: null,
	...over,
});

function setup(gateway: Record<string, unknown>, geo: Record<string, unknown> = {}) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			// The API's day in India, for the steps that ask none.
			{ provide: DateRulesGateway, useValue: { bounds: () => of({ today: '2026-12-18' }) } },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: OrdersGateway, useValue: gateway },
			{ provide: GeoGateway, useValue: geo },
			{
				provide: TranslocoService,
				useValue: { translate: saysRefusals(), getActiveLang: () => 'en' },
			},
		],
	});
	return modal;
}

function create<T>(type: new (...args: never[]) => T): T {
	TestBed.overrideComponent(type as never, { set: { imports: [], template: '' } });
	return TestBed.createComponent(type as never).componentInstance as T;
}

describe('Request online payment (oo07, pl05, K2)', () => {
	it('opens at the amount due with the store’s days, and sends exactly that', async () => {
		const gateway = {
			previewRequest: vi.fn(() => of(preview())),
			requestPayment: vi.fn(() => of({ id: 'req_1' })),
		};
		const modal = setup(gateway);
		const popup = create(OrderRequestPopup);
		await popup.start(order(), null, 24);
		expect(gateway.previewRequest).toHaveBeenCalledWith('ord_1', {});
		expect(popup.amount()).toBe('27700');
		expect(popup.validDays()).toBe(7);
		expect(popup.canSend()).toBe(true);
		await popup.send();
		expect(gateway.requestPayment).toHaveBeenCalledWith('ord_1', {
			amountINR: 27_700,
			validDays: 7,
			revision: 3,
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'req_1' });
	});

	it('keeps Send off while the server names a problem, and warns a customer billed in India off a foreign currency', async () => {
		const gateway = {
			previewRequest: vi.fn(() =>
				of(preview({ currency: 'USD', gateway: 'paypal', amount: 312.5, problem: 'more_than_due' })),
			),
		};
		setup(gateway);
		const popup = create(OrderRequestPopup);
		const billedInIndia = order({
			currency: 'USD',
			currencyRecord: { code: 'USD', pricedAt: '2026-12-01T06:00:00.000Z' } as never,
			addresses: { ...order().addresses, billing: { ...order().addresses?.billing, countryCode: 'IN' } },
		});
		await popup.start(billedInIndia, null, 2);
		expect(popup.canSend()).toBe(false);
		expect(popup.warnIndia()).toBe(true);
		// Rupees go to our own gateway: nothing to warn about.
		popup.order.set({ ...billedInIndia, currency: 'INR' });
		expect(popup.warnIndia()).toBe(false);
	});

	it('is in the order’s own currency, told at the price of the day the order took its rate', async () => {
		setup({ previewRequest: vi.fn(() => of(preview({ currency: 'GBP', amount: 115.85 }))) });
		const popup = create(OrderRequestPopup);
		await popup.start(
			order({ currency: 'GBP', currencyRecord: { pricedAt: '2026-12-01T06:00:00.000Z' } as never }),
			null,
			2,
		);
		expect([popup.currency(), popup.symbol(), popup.pricedOn()]).toEqual(['GBP', '£', '1 Dec 2026']);
		// Orders from before the rate was kept fall back to the day they were placed.
		popup.order.set(order({ currencyRecord: undefined, createdAt: '2026-11-20T06:00:00.000Z' }));
		expect([popup.symbol(), popup.pricedOn()]).toEqual(['₹', '20 Nov 2026']);
	});

	it('shows the old request’s rate beside the new one’s when asking again', async () => {
		setup({ previewRequest: vi.fn(() => of(preview({ currency: 'USD', rateFromINR: 1 / 94.1 }))) });
		const popup = create(OrderRequestPopup);
		await popup.start(
			order({ currency: 'USD' }),
			{ currency: 'USD', rateFromINR: 1 / 93.55, amount: 338.23 } as never,
			4,
		);
		expect(popup.currency()).toBe('USD');
		expect([popup.oldRate(), popup.newRate()]).toEqual([93.55, 94.1]);
		expect(rupeesPerUnit(null)).toBeNull();
	});
});

describe('Switch to ₹ on the request popup (owner, 25 Dec 2026)', () => {
	const inPounds = (over: Record<string, unknown> = {}) =>
		order({
			currency: 'GBP',
			status: 'awaiting_payment',
			totalINR: 19_700,
			balance: { totalINR: 19_700 },
			addresses: { ...order().addresses, billing: { ...order().addresses?.billing, countryCode: 'IN' } },
			...over,
		});
	const inRupees = order({ id: 'ord_2', orderNumber: 'ST-2612-000002', status: 'awaiting_payment', revision: 0 });
	const refusedWith = (issue: Record<string, unknown>) => () =>
		throwError(() => ({ error: { error: { issues: [issue] } } }));
	const started = async (switchToRupees: unknown, first = inPounds()) => {
		confirm.yes = true;
		confirm.asked = [];
		const gateway = {
			previewRequest: vi.fn(() => of(preview())),
			switchToRupees: vi.fn(switchToRupees as () => unknown),
		};
		setup(gateway);
		const popup = create(OrderRequestPopup);
		await popup.start(first, null, 2);
		return { popup, gateway };
	};

	it('asks first, then goes on with the rupee order made in its place', async () => {
		const { popup, gateway } = await started(() => of({ order: inRupees }));
		expect([popup.warnIndia(), popup.canSwitch()]).toEqual([true, true]);
		await popup.switchToRupees();
		expect(confirm.asked).toEqual([
			expect.objectContaining({
				title: 'ord_rupees_title',
				params: { order: 'ST-2611-482190', total: '₹19,700' },
			}),
		]);
		expect(gateway.switchToRupees).toHaveBeenCalledWith('ord_1', { revision: 3 });
		expect(popup.remade()).toEqual({ from: 'ST-2611-482190', order: inRupees });
		expect([popup.order()?.id, popup.currency(), popup.warnIndia()]).toEqual(['ord_2', 'INR', false]);
		expect(gateway.previewRequest).toHaveBeenLastCalledWith('ord_2', {});
		expect(popup.busy()).toBe(false);
	});

	it('changes nothing when the answer is no, before it starts, or while it is at it', async () => {
		const { popup, gateway } = await started(() => of({ order: inRupees }), inPounds({ balance: undefined }));
		confirm.yes = false;
		await popup.switchToRupees();
		// An order read without its balance is asked about at its total.
		expect(confirm.asked).toEqual([
			expect.objectContaining({ params: expect.objectContaining({ total: '₹19,700' }) }),
		]);
		popup.busy.set(true);
		await popup.switchToRupees();
		popup.busy.set(false);
		popup.order.set(null);
		await popup.switchToRupees();
		expect(popup.canSwitch()).toBe(false);
		expect(gateway.switchToRupees).not.toHaveBeenCalled();
		expect(popup.remade()).toBeNull();
	});

	it.each([
		[
			{ code: 'order_has_money', message: 'Money has come in' },
			ORDER_REFUSALS.en['ord_rupees_problem_order_has_money'],
		],
		[
			{ code: 'location_out_of_scope', message: 'Not your location' },
			ORDER_REFUSALS.en['location_problem_location_out_of_scope'],
		],
		[{ code: 'stale_revision', message: 'x' }, ORDER_REFUSALS.en['ord_rupees_problem_stale_revision']],
		[{ code: 'brand_new', message: 'Not today' }, 'Not today'],
	])('says why it was refused: %o', async (issue, words) => {
		const { popup } = await started(refusedWith(issue));
		await popup.switchToRupees();
		expect(popup.error()).toBe(words);
		expect([popup.order()?.id, popup.remade(), popup.busy()]).toEqual(['ord_1', null, false]);
	});

	it('says so when no answer came', async () => {
		const { popup } = await started(() => throwError(() => new Error('offline')));
		await popup.switchToRupees();
		expect(popup.error()).toBe('ord_action_failed');
	});
});

describe('Close an open order (oo08)', () => {
	const closing = (over: Partial<OpenOrderClosePreview> = {}): OpenOrderClosePreview => ({
		pieces: 24,
		goodsINR: 127_700,
		shippingINR: 22_700,
		zone: 'international',
		shippingTrace: [],
		shippingPieces: [],
		totalINR: 150_400,
		paidINR: 127_700,
		dueINR: 22_700,
		paidAheadINR: 0,
		toAccount: null,
		problem: null,
		...over,
	});

	it('requests the rest online by default and hands that back to the page', async () => {
		const gateway = { closePreview: vi.fn(() => of(closing())), closeOpen: vi.fn(() => of({})) };
		const modal = setup(gateway);
		const popup = create(OrderClosePopup);
		await popup.start(order());
		expect(popup.then()).toBe('requestOnline');
		await popup.close();
		expect(gateway.closeOpen).toHaveBeenCalledWith('ord_1', {
			then: 'requestOnline',
			currency: 'INR',
			revision: 3,
		});
		expect(modal.close).toHaveBeenCalledWith({ then: 'requestOnline', dueINR: 22_700 });
	});

	it('offers nothing to request when paid ahead, and never closes to an account the server refuses', async () => {
		setup({ closePreview: vi.fn(() => of(closing({ dueINR: 0, paidAheadINR: 500 }))) });
		const paid = create(OrderClosePopup);
		await paid.start(order());
		expect(paid.then()).toBe('recordLater');
		expect(paid.canClose()).toBe(true);
		setup({
			closePreview: vi.fn(() => of(closing({ toAccount: { allowed: false, reason: 'overLimit' } }))),
		});
		const refused = create(OrderClosePopup);
		await refused.start(order());
		refused.then.set('toAccount');
		expect(refused.canClose()).toBe(false);
		setup({ closePreview: vi.fn(() => of(closing({ problem: 'cannot_ship', shippingINR: null }))) });
		const unshippable = create(OrderClosePopup);
		await unshippable.start(order());
		expect(unshippable.canClose()).toBe(false);
	});
});

describe('Add invoice address (od04)', () => {
	it('fills the State and city from the PIN, keeps the order’s mobile, and stores how it was confirmed', async () => {
		const gateway = { setInvoiceAddress: vi.fn(() => of({ id: 'ord_1' })) };
		const geo = {
			pin: vi.fn(() =>
				of({
					pin: '700019',
					found: true,
					city: 'Kolkata',
					subdivisionCode: 'WB',
					state: 'West Bengal',
					gstStateCode: '19',
					deliverable: null,
				}),
			),
		};
		const modal = setup(gateway, geo);
		const popup = create(OrderInvoiceAddressPopup);
		popup.start(order());
		expect(popup.fullName()).toBe('Arjun Mehta');
		popup.line1.set('7B Ballygunge Place');
		await popup.lookUpPin('70001');
		expect(popup.pinShapeWrong()).toBe(true);
		expect(popup.canSave()).toBe(false);
		await popup.lookUpPin('700019');
		expect(popup.subdivisionCode()).toBe('WB');
		expect(popup.city()).toBe('Kolkata');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(gateway.setInvoiceAddress).toHaveBeenCalledWith('ord_1', {
			address: {
				fullName: 'Arjun Mehta',
				line1: '7B Ballygunge Place',
				city: 'Kolkata',
				state: 'West Bengal',
				subdivisionCode: 'WB',
				postalCode: '700019',
				countryCode: 'IN',
				mobile: { countryCallingCode: '44', number: '7700900123' },
			},
			confirmedHow: 'phoneCall',
			revision: 3,
		});
		expect(modal.close).toHaveBeenCalled();
	});

	it('says so when India Post doesn’t list the PIN', async () => {
		setup({}, { pin: vi.fn(() => of({ pin: '999999', found: false })) });
		const popup = create(OrderInvoiceAddressPopup);
		popup.start(order());
		await popup.lookUpPin('999999');
		expect(popup.pinNote()).toBe('unknown');
	});
});
