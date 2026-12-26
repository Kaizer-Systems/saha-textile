// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { BusinessReceiptPopup } from '@features/business/business-receipt-popup';
import { PostalAddressForm } from '@shared/ui/postal-address-form/postal-address-form';

import { OrderCheckout } from './checkout/order-checkout';
import { OrderDisputePopup } from './details/order-dispute-popup';
import { OrderPaymentPopup } from './details/order-payment-popup';
import { OrderPaypalRefundPopup } from './details/order-paypal-refund-popup';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { DateBoundsQuery, DateBoundsView, DateFieldId } from '@saha-textile/contracts';

/**
 * The day of money in every form of an order or a customer that asks for one, drawn as the page draws it (date rules,
 * Q7; ruling 30): picked from the calendar; the page's HTML changed by hand; a computer whose clock is a day ahead; a
 * tab left open over midnight in India; and the API's refusal, said in words. It is 10 November 2026 in India.
 */
const [TODAY, NEXT, YEAR_ON, PICKED] = ['2026-11-10', '2026-11-11', '2027-11-09', '2026-11-06'];
/** 11:50 at night in India on the 10th. */
const LATE = new Date('2026-11-10T18:20:00.000Z');

/** What the API's clock says; the computer's is the fake timers'. */
let today = TODAY;
let asked: DateBoundsQuery[] = [];
const limits = (query: DateBoundsQuery): DateBoundsView =>
	({
		field: query.field,
		meaning: 'event',
		grain: 'day',
		first: { on: '2026-11-04', why: 'before_event', event: 'order' },
		last: { on: today, why: 'after_today' },
		shut: [],
		posts: [],
		asOf: today === TODAY ? LATE.toISOString() : '2026-11-10T18:40:00.000Z',
		today,
		horizonMonths: 12,
		staffBackDays: 7,
		opensOn: today,
	}) as DateBoundsView;

const order = { id: 'ord_1', orderNumber: 'ST-2611-000001', revision: 4, currency: 'INR', totalINR: 1_000 };
const paypal = { id: 'pay_1', method: 'gateway', state: 'received', currency: 'GBP', amount: 10, amountINR: 1_000 };
const detail = {
	order: { ...order, status: 'delivered' },
	payments: [{ ...paypal, gateway: { id: 'paypal', reference: '3XK40215RT6625843' } }],
};
const dispute = (over: object) => ({
	id: 'pdp_1',
	version: 2,
	currency: 'GBP',
	amount: 10,
	heldINR: 1_000,
	walletHeldINR: 0,
	paymentId: 'pay_1',
	kind: 'dispute',
	caseId: 'PP-D-1',
	openedOn: '2026-11-05',
	recoveries: [],
	...over,
});
const home = {
	id: 'addr_home',
	isDefault: true,
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const priced = {
	currency: 'INR',
	lines: [{ lineId: 'l1', title: 'Silk saree', lineTotal: 1_000, problem: null }],
	coupons: [],
	couponRefusals: [],
	shipping: { chargeINR: 0, charge: 0, zone: 'domestic', trace: [], pieces: [], ruleSets: [], cannotShip: [] },
	totals: { goodsINR: 1_000, couponINR: 0, shippingINR: 0, totalINR: 1_000, total: 1_000 },
	gateway: 'ccavenue',
	warnings: [],
	invoiceAddress: { source: 'billing', needed: false },
	credit: null,
	methodsOff: [],
	linkValidDays: 7,
};

/** Every save of these forms, with what was sent; `refused` is what the API answers instead. */
let sent: Record<string, unknown>[] = [];
let refused: unknown = null;
const save = (...args: unknown[]) => {
	sent.push(args.at(-1) as Record<string, unknown>);
	return refused ? throwError(() => refused) : of({ order });
};

function draw<T>(component: Type<T>, language: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: language },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['order.create', 'order.payment']) } },
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: DateBoundsQuery) => {
						asked.push(query);
						return of(limits(query));
					},
				},
			},
			{
				provide: OrdersGateway,
				useValue: {
					paymentPrefill: () => of({ amountINR: 1_000 }),
					recordPayment: save,
					recordPaypalRefund: save,
					recordDispute: save,
					closeDispute: save,
					recoverDispute: save,
					buyerAddresses: () => of([home]),
					checkoutQuote: () => of(priced),
					create: save,
				},
			},
			{ provide: BusinessesGateway, useValue: { openOrders: () => of([]), recordReceipt: save } },
			{
				provide: ReturnsGateway,
				useValue: {
					view: () =>
						of({ documents: [{ kind: 'creditNote', id: 'cn_1', number: 'CN/1', amountINR: 1_000 }] }),
				},
			},
			{
				provide: LedgerGateway,
				useValue: {
					chart: () =>
						of({
							groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
							ledgers: [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }],
						}),
				},
			},
			{
				provide: LocationsGateway,
				useValue: { chip: () => throwError(() => new Error('down')), list: () => of([]) },
			},
			// No methods set up: the fixed lists stay.
			{ provide: PaymentMethodsGateway, useValue: { choices: () => of({ methods: [] }) } },
		],
	});
	TestBed.overrideComponent(OrderCheckout, {
		remove: { imports: [PostalAddressForm] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	if ((component as unknown) === OrderCheckout) {
		const draft = TestBed.inject(OrderDraftStore);
		draft.clear();
		draft.setBuyer({ kind: 'person', customer: { id: 'cus_1', name: 'Priya Sharma' } } as never);
		draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
	}
	const fixture = TestBed.createComponent(component);
	document.body.append(fixture.nativeElement);
	return fixture;
}

/** One form with its date: how it is opened and filled but for the day, saved, and where the day is sent. */
interface MoneyForm {
	what: string;
	box: string;
	field: DateFieldId;
	/** Which record's limits are asked for. */
	about: Partial<DateBoundsQuery>;
	component: Type<unknown>;
	open: (page: never) => unknown;
	day: (body: never) => string;
	/** The tab for money from abroad has a Save of its own. */
	abroad?: true;
}
const paid = ({ payment }: { payment: { payment: { receivedOn: string } } }) => payment.payment.receivedOn;
const disputeForm = (page: OrderDisputePopup, mode: 'close' | 'recovery', over: object) =>
	page.start(mode, detail as never, dispute(over) as never);
const FORMS: MoneyForm[] = [
	{
		what: 'Record payment',
		box: 'pay_on',
		field: 'payment.receivedOn',
		about: { record: 'ord_1' },
		component: OrderPaymentPopup,
		open: async (page: OrderPaymentPopup) => {
			await page.start(order as never);
			page.reference.set('UTR 1');
		},
		day: ({ receivedOn }: { receivedOn: string }) => receivedOn,
	},
	{
		what: 'Record payment, money from abroad',
		abroad: true,
		box: 'pay_fira_date',
		field: 'payment.receivedOn',
		about: { record: 'ord_1' },
		component: OrderPaymentPopup,
		open: async (page: OrderPaymentPopup) => {
			await page.start(order as never, true);
			page.tab.set('abroad');
			page.amountSent.set('12');
			page.bankRate.set('84.5');
			page.firaNumber.set('FIRA1');
			page.bankReference.set('SWIFT 1');
		},
		// The one day stands for both.
		day: ({ receivedOn, abroad }: { receivedOn: string; abroad: { firaDate: string } }) =>
			receivedOn === abroad.firaDate ? receivedOn : 'two days',
	},
	...(['upi', 'card'] as const).map((method): MoneyForm => ({
		what: `Create order, paid by ${method}`,
		box: 'pay_on_ck',
		field: 'payment.receivedOn',
		about: {},
		component: OrderCheckout,
		open: (page: OrderCheckout) => {
			page.method.set(method);
			page.reference.set('UTR 1');
		},
		day: paid,
	})),
	{
		what: 'A receipt on a business’s account',
		box: 'receipt_on',
		field: 'businessReceipt.receivedOn',
		about: { record: 'biz_1' },
		component: BusinessReceiptPopup,
		open: async (page: BusinessReceiptPopup) => {
			await page.start({ id: 'biz_1', legalName: 'Ganguly Stores' } as never);
			page.setAmount('500');
			page.reference.set('UTR 1');
		},
		day: ({ receivedOn }: { receivedOn: string }) => receivedOn,
	},
	{
		what: 'A refund made in PayPal',
		box: 'ppr_date',
		field: 'paypalRefund.date',
		about: { record: 'ord_1', row: 'cn_1' },
		component: OrderPaypalRefundPopup,
		open: async (page: OrderPaypalRefundPopup) => {
			await page.start(detail as never);
			page.transactionId.set('7MD19352WX8841305');
			page.amount.set('10');
			page.rupeesDebited.set('1000');
			page.reason.set('Colour mismatch');
		},
		day: ({ date }: { date: string }) => date,
	},
	{
		what: 'A dispute recorded',
		box: 'dpp_opened',
		field: 'dispute.openedOn',
		about: { record: 'ord_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await page.start('record', detail as never, null);
			page.caseId.set('PP-D-1');
			page.amount.set('10');
			page.held.set('1000');
		},
		day: ({ openedOn }: { openedOn: string }) => openedOn,
	},
	{
		what: 'A dispute closed',
		box: 'dpp_on',
		field: 'dispute.closedOn',
		about: { record: 'pdp_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await disputeForm(page, 'close', { status: 'open' });
			page.back.set('1000');
		},
		day: ({ on }: { on: string }) => on,
	},
	{
		what: 'Money paid back after a lost dispute',
		box: 'dpp_received',
		field: 'dispute.paidBackOn',
		about: { record: 'pdp_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await disputeForm(page, 'recovery', { status: 'lost', close: { receivableINR: 1_000, on: '2026-11-06' } });
			page.bankLedgerId.set('led_hdfc');
			page.reference.set('600412');
		},
		day: ({ on }: { on: string }) => on,
	},
];

const NOT_YET = 'nothing was sent';

async function openForm(form: MoneyForm, language: 'en' | 'bn' = 'en') {
	const fixture = draw(form.component, language);
	const page = fixture.componentInstance as {
		save?: () => Promise<void>;
		place?: () => Promise<void>;
		canSave?: () => boolean;
		canSaveAbroad?: () => boolean;
		canPlace?: () => boolean;
		error: () => string | null;
	};
	const turn = async () => {
		for (let i = 0; i < 6; i++) {
			await vi.advanceTimersByTimeAsync(1);
			fixture.detectChanges();
		}
	};
	// A pop-up is given its order before it is drawn, as the page does; Create order is a page, drawn at once.
	if (form.component === OrderCheckout) await turn();
	await form.open(page as never);
	await turn();
	const root = fixture.nativeElement as HTMLElement;
	const box = () => root.querySelector(`#${form.box}`) as HTMLInputElement;
	const click = (target: Element | null | undefined) => {
		(target as HTMLElement).click();
		fixture.detectChanges();
	};
	return {
		page,
		box,
		turn,
		ready: () => (form.abroad ? page.canSaveAbroad : (page.canSave ?? page.canPlace))?.call(page),
		/** Saves by the form's own function; the day that went out. */
		send: async () => {
			await (page.save ?? page.place)?.call(page);
			await turn();
			const body = sent.at(-1);
			return body ? form.day(body as never) : NOT_YET;
		},
		/** The calendar's day by its name, as a screen reader finds it. */
		day: (name: string) => {
			click(box());
			return [...document.querySelectorAll<HTMLElement>('.ngb-dp-day')]
				.find((cell) => cell.getAttribute('aria-label')?.startsWith(name))
				?.querySelector('.custom-day');
		},
		click,
	};
}

beforeEach(() => {
	vi.useFakeTimers({ now: LATE });
	today = TODAY;
	asked = [];
	sent = [];
	refused = null;
});
afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	sessionStorage.clear();
	setDateLanguage('en');
	vi.useRealTimers();
});

describe.each(FORMS)('$what', (form) => {
	it('sends the day picked in the calendar, within the limits of its own record', async () => {
		const { box, day, click, ready, send } = await openForm(form);
		expect(asked[0]).toEqual({ field: form.field, ...form.about });
		expect(box().value).toBe('Tue, 10 Nov 2026');
		click(day('Fri, 6 Nov 2026'));
		expect(box().value).toBe('Fri, 6 Nov 2026');
		expect(ready()).toBe(true);
		expect(await send()).toBe(PICKED);
	});

	it('sends no other day when the page’s HTML is changed by hand', async () => {
		const { box, send } = await openForm(form);
		const input = box();
		for (const name of ['readonly', 'max', 'type']) input.removeAttribute(name);
		input.value = YEAR_ON;
		for (const event of ['input', 'change', 'blur']) input.dispatchEvent(new Event(event, { bubbles: true }));
		expect(await send()).toBe(TODAY);
	});

	it('starts on India’s day by the API’s clock when the computer’s is a day ahead', async () => {
		vi.setSystemTime(new Date('2026-11-11T18:20:00.000Z'));
		const { send } = await openForm(form);
		expect(await send()).toBe(TODAY);
	});

	it('left open over midnight, keeps the day it shows and offers the new one', async () => {
		const { box, day, click, turn, ready, send } = await openForm(form);
		today = NEXT;
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await turn();
		expect(box().value).toBe('Tue, 10 Nov 2026');
		expect(ready()).toBe(true);
		click(day('Wed, 11 Nov 2026'));
		expect(await send()).toBe(NEXT);
	});

	it('says the API’s refusal in words, in the language of the screen', async () => {
		refused = {
			error: {
				error: {
					code: 'BAD_REQUEST',
					message: 'Validation failed',
					issues: [
						{
							path: 'on',
							code: 'date_after_today',
							message: 'said in English by the API',
							params: {
								field: form.field,
								sent: NEXT,
								boundary: TODAY,
								first: '2026-11-04',
								last: TODAY,
							},
						},
					],
				},
			},
		};
		for (const language of ['en', 'bn'] as const) {
			setDateLanguage(language);
			const { page, send } = await openForm(form, language);
			await send();
			const words = page.error() ?? '';
			expect(words).toContain(language === 'en' ? '11 Nov 2026' : '11 নভেঃ 2026');
			expect(words).not.toContain('said in English');
		}
	});
});

describe('a day that can’t be used', () => {
	it('keeps every form from being sent, and says why under the box', async () => {
		for (const form of FORMS) {
			const { page, box, turn, ready } = await openForm(form);
			const value = (page as unknown as Record<string, { set(day: string): void }>)[
				{
					pay_fira_date: 'firaDate',
					ppr_date: 'date',
					dpp_opened: 'openedOn',
					dpp_on: 'on',
					dpp_received: 'on',
				}[form.box] ?? 'receivedOn'
			];
			value?.set(NEXT);
			await turn();
			expect([form.what, ready(), box().classList.contains('is-invalid')]).toEqual([form.what, false, true]);
			value?.set('');
			await turn();
			expect([form.what, ready()]).toEqual([form.what, false]);
		}
	});
});
