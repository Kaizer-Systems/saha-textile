import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { counterProblemKey } from '@core/counter/counter-refusal';
import { CounterGateway } from '@core/counter/counter.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { paperBooks } from '@core/orders/paper-books.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CounterDesk, addressLine, counterWrites } from './counter-desk';
import { CounterPayment, rupeesTyped, type CounterPaymentStart } from './counter-payment';
import { CounterSale } from './counter-sale';

import type { AdminProductCard, BusinessBuyerOption, CustomerBuyerOption } from '@saha-textile/contracts';

/**
 * Counter mode in Create order (accounts brief P1; Order to Invoice brief, picture 12 as redrawn on 22 Dec): the
 * switch card on top, what the counter holds (`CounterDesk`), and its Take payment popup (P2).
 */

const opened: Blob[] = [];
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	openPdf: (blob: Blob) => void opened.push(blob),
}));

afterEach(() => {
	opened.length = 0;
});

const GAR = { locationId: 'loc_gar', name: 'Gariahat store', place: 'Kolkata, West Bengal', sheetOpen: true };
const BAR = { locationId: 'loc_bar', name: 'Barasat store', place: 'Barasat, West Bengal', sheetOpen: false };
const priced = (sku: string, price: number, problem: string | null = null) => ({
	lineId: sku,
	productId: `p_${sku}`,
	title: sku,
	sku,
	unitPriceINR: price,
	lineTotalINR: price,
	children: [],
	problem,
});
const card = (patch: Partial<AdminProductCard> = {}): AdminProductCard =>
	({
		productId: 'p_tnt',
		title: 'Tant',
		imageUrl: null,
		categoryIds: [],
		hasVariants: false,
		soldBy: 'piece',
		shortestCutTenths: null,
		stock: 3,
		retailINR: 1250,
		price: 1250,
		zonePrice: null,
		isBundle: false,
		setsPossible: null,
		...patch,
	}) as AdminProductCard;
const SHREYA: CustomerBuyerOption = {
	id: 'cus_1',
	name: 'Shreya Ghosh',
	email: null,
	phone: '+919831122334',
	addressCount: 1,
};
const NANDINI = {
	id: 'biz_1',
	legalName: 'Nandini Boutique LLP',
	tradeName: 'Nandini Boutique',
	gstin: '19AAAAA0000A1Z5',
	phone: '+91 90000 11111',
} as BusinessBuyerOption;
const ADDRESS = {
	id: 'adr_1',
	fullName: 'Shreya Ghosh',
	line1: '5 Lake Road',
	city: 'Kolkata',
	postalCode: '700029',
	country: 'IN',
	isDefault: true,
};

/** Sold by (Salesman and commission brief a1, owner 23 Dec 2026): every counter bill names one of the shop's staff. */
const SOHINI = { employeeId: 'emp_sohini', name: 'Sohini Pal', code: 'E015', designation: 'Sales' };

/** The methods taken at the Gariahat counter (revision 9, F3). */
const COUNTER_METHODS = [
	{ id: 'pm_cash', kind: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' }, label: null, instruments: [], off: null },
];

function setup(
	options: {
		permissions?: string[];
		stores?: (typeof GAR)[];
		current?: string | null;
		quote?: (write: { lines: unknown[] }) => unknown;
		answers?: unknown[];
		scan?: (code: string) => unknown;
		addresses?: () => unknown;
		print?: () => unknown;
		/** Revision 9 (F3): the counter's methods from Settings › Payment methods. */
		methods?: () => unknown;
	} = {},
) {
	const queue = [...(options.answers ?? [])];
	const instance = { start: vi.fn(async () => undefined), alreadyMade: () => false };
	const modals = {
		open: vi.fn(() => {
			const answer = queue.shift();
			return {
				componentInstance: instance,
				result: answer === undefined ? Promise.reject(new Error('dismissed')) : Promise.resolve(answer),
			};
		}),
	};
	const gateway = {
		here: vi.fn(() => of({ current: options.current ?? null, stores: options.stores ?? [GAR] })),
		scan: vi.fn((code: string) =>
			options.scan
				? (options.scan(code) as never)
				: code === 'TNT-WHT'
					? of({ productId: 'p_tnt', variationId: 'v_wht', sku: 'TNT-WHT', title: 'Tant', soldBy: 'piece' })
					: code === 'HLC'
						? of({ productId: 'p_hlc', variationId: null, sku: 'HLC', title: 'Handloom', soldBy: 'metre' })
						: throwError(() => new Error('counter_code_unknown')),
		),
		quote: vi.fn((write: { lines: unknown[] }) =>
			of(
				options.quote
					? options.quote(write)
					: {
							lines: write.lines.map((_l, i) => priced(`S${i}`, 1000)),
							taxableINR: 952.38 * write.lines.length,
							cgstINR: 23.81 * write.lines.length,
							sgstINR: 23.81 * write.lines.length,
							totalINR: 1000 * write.lines.length,
							problems: [],
						},
			),
		),
		print: vi.fn(() => (options.print ? (options.print() as never) : of(new Blob(['%PDF'])))),
	};
	const orders = {
		buyerAddresses: vi.fn(() => (options.addresses ? (options.addresses() as never) : of([ADDRESS]))),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CounterSale,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			// Create order provides the desk; here the switch card and the test share one.
			CounterDesk,
			{ provide: CounterGateway, useValue: gateway },
			{
				provide: PaymentMethodsGateway,
				useValue: {
					choices: vi.fn(() =>
						options.methods ? (options.methods() as never) : of({ methods: COUNTER_METHODS }),
					),
				},
			},
			{ provide: OrdersGateway, useValue: orders },
			paperBooks().provider,
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['cash.count']) } },
		],
	});
	const fixture = TestBed.createComponent(CounterSale);
	fixture.detectChanges();
	const desk = TestBed.inject(CounterDesk);
	return { fixture, desk, gateway, orders, modals, notifier, instance };
}

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		TestBed.tick();
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

describe('the Sold at the counter switch (P1, picture 12)', () => {
	it('stays hidden without the counter permission or a store with a till', async () => {
		const none = setup({ permissions: [] });
		await settle(none.fixture);
		expect(none.gateway.here).not.toHaveBeenCalled();
		expect(none.desk.stores()).toEqual([]);
		const noStore = setup({ stores: [] });
		await settle(noStore.fixture);
		expect(noStore.fixture.nativeElement.textContent.trim()).toBe('');
	});

	it('switches on and off, then says the shop you are in, its cash sheet, and that only its stock sells', async () => {
		const { fixture, desk } = setup();
		await settle(fixture);
		expect(desk.store()).toEqual(GAR);
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('#counter_here')).toBeNull();
		const toggle = el.querySelector('#counter_on') as HTMLInputElement;
		toggle.checked = true;
		toggle.dispatchEvent(new Event('change'));
		await settle(fixture);
		expect(desk.on()).toBe(true);
		expect(el.querySelector('#counter_store')).toBeNull();
		expect(el.querySelector('#counter_here')?.textContent).toContain('counter_sheet_open');
		expect(el.querySelector('#counter_here')?.textContent).toContain('counter_only_here');
		toggle.checked = false;
		toggle.dispatchEvent(new Event('change'));
		expect(desk.on()).toBe(false);
	});

	it('asks which store when the chip is on all locations and there are several, or takes the chip’s', async () => {
		const two = setup({ stores: [GAR, BAR] });
		await settle(two.fixture);
		two.desk.toggle(true);
		await settle(two.fixture);
		expect(two.desk.store()).toBeNull();
		const select = two.fixture.nativeElement.querySelector('#counter_store') as HTMLSelectElement;
		select.value = 'loc_bar';
		select.dispatchEvent(new Event('change'));
		await settle(two.fixture);
		expect(two.desk.store()).toEqual(BAR);
		expect(two.fixture.nativeElement.textContent).toContain('counter_sheet_not_open');
		select.value = '';
		select.dispatchEvent(new Event('change'));
		expect(two.desk.picked()).toBeNull();

		const chip = setup({ stores: [GAR, BAR], current: 'loc_bar' });
		await settle(chip.fixture);
		expect(chip.desk.store()).toEqual(BAR);
	});
});

describe('the counter’s bill (P1, picture 12)', () => {
	it('adds a scanned SKU, again to the same line, fabric by the metre; anything else stays a search', async () => {
		const { fixture, desk } = setup();
		await settle(fixture);
		desk.toggle(true);
		expect(await desk.scan('  ')).toBe(false);
		expect(await desk.scan('TNT-WHT')).toBe(true);
		expect(await desk.scan(' TNT-WHT ')).toBe(true);
		expect(await desk.scan('HLC')).toBe(true);
		expect(await desk.scan('tant')).toBe(false);
		expect(desk.lines().map((l) => [l.productId, l.variationId, l.quantity, l.scanned])).toEqual([
			['p_tnt', 'v_wht', 2, true],
			['p_hlc', null, 10, true],
		]);
		expect(desk.quantityWords(desk.lines()[0]!)).toBe('2');
		expect(desk.quantityWords(desk.lines()[1]!)).toBe('ord_metres');
		expect(desk.rupees(1250)).toBe('₹1,250');
	});

	it('changes lines, and − to nothing takes one off', async () => {
		const { fixture, desk } = setup();
		await settle(fixture);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		desk.addLine({ productId: 'p_b', variationId: null, soldBy: 'piece', scanned: false });
		const [a, b] = desk.lines();
		desk.change(a!.key, 1);
		desk.change(b!.key, -1);
		expect(desk.lines().map((l) => l.quantity)).toEqual([2]);
	});

	it('adds from a card: a plain piece, a variant picked, a set configured, and nothing when a popup is closed', async () => {
		const bundle = { levels: [] };
		const { fixture, desk, instance } = setup({
			answers: [{ variationId: 'v_red' }, undefined, bundle, undefined],
		});
		await settle(fixture);
		await desk.add(card({ soldBy: 'metre' }));
		await desk.add(card({ hasVariants: true }));
		await desk.add(card({ hasVariants: true, productId: 'p_x' }));
		await desk.add(card({ isBundle: true, productId: 'p_set' }));
		await desk.add(card({ isBundle: true, productId: 'p_set2' }));
		expect(instance.start).toHaveBeenCalledTimes(4);
		// §8: a variant is picked with each variant's stock at this store.
		expect(instance.start).toHaveBeenCalledWith(
			expect.objectContaining({ hasVariants: true }),
			'INR',
			null,
			'loc_gar',
			false,
		);
		expect(desk.lines().map((l) => [l.productId, l.variationId, l.quantity, !!l.bundle])).toEqual([
			['p_tnt', null, 10, false],
			['p_tnt', 'v_red', 1, false],
			['p_set', null, 1, true],
		]);
		// A set is always its own line.
		desk.addLine({
			productId: 'p_set',
			variationId: null,
			soldBy: 'piece',
			scanned: false,
			bundle: bundle as never,
		});
		expect(desk.lines()).toHaveLength(4);
		expect(counterWrites(desk.lines()).at(-1)).toMatchObject({ productId: 'p_set', bundle });
	});

	it('without a store, picks a variant from every location’s stock (§8)', async () => {
		const { fixture, desk, instance } = setup({ stores: [], answers: [undefined] });
		await settle(fixture);
		expect(desk.store()).toBeNull();
		expect(desk.write()).toBeNull();
		await desk.add(card({ hasVariants: true }));
		expect(instance.start).toHaveBeenCalledWith(
			expect.objectContaining({ hasVariants: true }),
			'INR',
			null,
			null,
			false,
		);
	});

	it('prices the bill with its tax, and lets payment start only for lines the invoice can take', async () => {
		const quote = vi.fn((write: { lines: unknown[] }) => ({
			lines: write.lines.map((_l, i) => priced(`S${i}`, 30_000, i === 1 ? 'limited' : null)),
			taxableINR: 28_571.43 * write.lines.length,
			cgstINR: 714.29 * write.lines.length,
			sgstINR: 714.28 * write.lines.length,
			totalINR: 30_000 * write.lines.length,
			problems: [],
			// Rule 46's limit as the API reads it from RS-GST for today.
			addressLimitINR: 50_000,
		}));
		const { fixture, desk } = setup({ quote });
		await settle(fixture);
		expect([desk.total(), desk.taxable(), desk.gst()]).toEqual([0, 0, 0]);
		desk.toggle(true);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		// Its price is still on the way.
		expect([desk.total(), desk.taxable(), desk.gst(), desk.rows()[0]?.priced]).toEqual([null, null, null, null]);
		await settle(fixture);
		expect([desk.total(), desk.taxable(), desk.gst()]).toEqual([30_000, 28_571.43, 1428.57]);
		expect(desk.rows()[0]?.priced?.sku).toBe('S0');
		// Nobody named as the salesman yet: Take payment waits, and waits again once they are cleared.
		expect(desk.canPay()).toBe(false);
		desk.setSalesman(SOHINI);
		expect([desk.salesman(), desk.canPay()]).toEqual([SOHINI, true]);
		desk.setSalesman(null);
		expect([desk.salesman(), desk.canPay()]).toEqual([null, false]);
		desk.setSalesman(SOHINI);
		desk.addLine({ productId: 'p_b', variationId: null, soldBy: 'piece', scanned: false });
		await settle(fixture);
		// ₹60,000 is at or above the limit: the bill needs the buyer's name and address.
		expect(desk.addressNeeded()).toBe(true);
		expect(desk.nameMissing()).toBe(true);
		expect(desk.addressWhy()).toBe('counter_needs_address_value');
		expect(desk.canPay()).toBe(false);
		desk.setBillBuyer({ name: 'Shreya', phone: '9831122334' });
		expect(desk.nameMissing()).toBe(false);
		expect(desk.canPay()).toBe(false);
		desk.address.set('5 Lake Rd');
		expect(desk.canPay()).toBe(true);
		expect(desk.buyer()).toEqual({ phone: '9831122334', name: 'Shreya', address: '5 Lake Rd', gstin: '' });
	});

	it('asks for no address by value when the API says no limit is in force, only for a GSTIN (rule 46)', async () => {
		const quote = vi.fn((write: { lines: unknown[] }) => ({
			lines: write.lines.map((_l, i) => priced(`S${i}`, 90_000, null)),
			taxableINR: 0,
			cgstINR: 0,
			sgstINR: 0,
			totalINR: 90_000 * write.lines.length,
			problems: [],
			addressLimitINR: null,
		}));
		const { fixture, desk } = setup({ quote });
		await settle(fixture);
		desk.toggle(true);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		await settle(fixture);
		desk.setSalesman(SOHINI);
		expect(desk.total()).toBe(90_000);
		expect(desk.addressNeeded()).toBe(false);
		expect(desk.addressWhy()).toBe('');
		// Typed while it was needed, then not needed: the address stays off the bill.
		desk.address.set('5 Lake Rd');
		expect(desk.buyer().address).toBe('');
		desk.setKind('business');
		expect(desk.canPay()).toBe(false);
		desk.pickBusiness(NANDINI);
		await settle(fixture);
		expect(desk.addressNeeded()).toBe(true);
		expect(desk.addressWhy()).toBe('counter_needs_address_gstin');
		expect(desk.buyer()).toEqual({
			phone: '+91 90000 11111',
			name: 'Nandini Boutique LLP',
			address: '5 Lake Road, Kolkata, 700029',
			gstin: '19AAAAA0000A1Z5',
		});
		expect(desk.canPay()).toBe(true);
	});

	it('holds payment back for a line that can’t be sold, a line the invoice can’t take, or prices still coming', async () => {
		const blocked = setup({
			quote: (write) => ({
				lines: write.lines.map(() => priced('X', 100, 'out_of_stock')),
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 100,
				problems: [],
			}),
		});
		await settle(blocked.fixture);
		blocked.desk.toggle(true);
		blocked.desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await settle(blocked.fixture);
		expect(blocked.desk.canPay()).toBe(false);

		const noHsn = setup({
			quote: () => ({
				lines: [priced('X', 100)],
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 100,
				problems: [{ sku: 'X', problem: 'hsn_missing' }],
			}),
		});
		await settle(noHsn.fixture);
		noHsn.desk.toggle(true);
		noHsn.desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await settle(noHsn.fixture);
		expect(noHsn.desk.canPay()).toBe(false);

		const short = setup({
			quote: () => ({ lines: [], taxableINR: 0, cgstINR: 0, sgstINR: 0, totalINR: 0, problems: [] }),
		});
		await settle(short.fixture);
		short.desk.toggle(true);
		short.desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await settle(short.fixture);
		expect(short.desk.rows()[0]?.priced).toBeNull();
		expect(short.desk.canPay()).toBe(false);
		expect(setup({ stores: [GAR, BAR] }).desk.canPay()).toBe(false);
	});
});

describe('the buyer at the counter (picture 12)', () => {
	it('starts as the walk-in customer; a past buyer brings their saved address, a typed one is kept', async () => {
		const { fixture, desk, orders } = setup();
		await settle(fixture);
		expect(desk.buyer()).toEqual({ phone: '', name: '', address: '', gstin: '' });
		desk.pickCustomer(SHREYA);
		await settle(fixture);
		expect(orders.buyerAddresses).toHaveBeenCalledWith('person', 'cus_1');
		expect(desk.address()).toBe('5 Lake Road, Kolkata, 700029');
		expect(desk.buyer().name).toBe('Shreya Ghosh');
		desk.pickCustomer({ ...SHREYA, id: 'cus_2', addressCount: 0 });
		expect(orders.buyerAddresses).toHaveBeenCalledTimes(1);
		desk.address.set('Typed');
		desk.pickBusiness(null);
		expect(desk.business()).toBeNull();
		desk.walkIn();
		expect([desk.customer(), desk.billBuyer(), desk.address()]).toEqual([null, null, '']);
	});

	it('keeps an address typed while the saved one was still coming, and types one when none is found', async () => {
		let answer: (rows: unknown[]) => void = () => undefined;
		const { fixture, desk } = setup({ addresses: () => new Promise((resolve) => (answer = resolve)) });
		await settle(fixture);
		desk.pickCustomer(SHREYA);
		desk.address.set('Typed meanwhile');
		answer([ADDRESS]);
		await settle(fixture);
		expect(desk.address()).toBe('Typed meanwhile');

		const down = setup({ addresses: () => throwError(() => new Error('down')) });
		await settle(down.fixture);
		down.desk.pickBusiness(NANDINI);
		await settle(down.fixture);
		expect(down.desk.address()).toBe('');
	});

	it('puts a saved address on one line: the default one, else the first, else nothing', () => {
		const second = { ...ADDRESS, id: 'adr_2', line1: 'Flat 2', line2: 'Gariahat', isDefault: false };
		expect(addressLine([second, ADDRESS])).toBe('5 Lake Road, Kolkata, 700029');
		expect(addressLine([second])).toBe('Flat 2, Gariahat, Kolkata, 700029');
		expect(addressLine([])).toBe('');
	});
});

describe('taking payment from the counter (P2)', () => {
	const sold = {
		orderId: 'ord_1',
		orderNumber: 'ST-1',
		invoiceId: 'ti_1',
		invoiceNumber: 'TI/26-27/000153',
		totalINR: 1000,
		changeINR: 0,
		receiptNumbers: [],
		print: 'roll80',
	};

	it('hands the popup the bill, then clears it, says so and prints the invoice', async () => {
		const { fixture, desk, instance, notifier, gateway } = setup({ answers: [sold] });
		await settle(fixture);
		await desk.takePayment();
		expect(instance.start).not.toHaveBeenCalled();
		desk.toggle(true);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		desk.addLine({ productId: 'p_m', variationId: null, soldBy: 'metre', scanned: false });
		desk.setBillBuyer({ name: 'Shreya', phone: '9831122334' });
		await settle(fixture);
		// No salesman named: the pop-up doesn't open.
		await desk.takePayment();
		expect(instance.start).not.toHaveBeenCalled();
		desk.setSalesman(SOHINI);
		await desk.takePayment();
		const start = (instance.start.mock.calls[0] as unknown[])[0] as CounterPaymentStart;
		expect(start).toMatchObject({ store: GAR, totalINR: 2000, gstINR: 95.24, pieces: 2 });
		expect(start.methods).toEqual(COUNTER_METHODS);
		expect(start.sale.buyer).toEqual({ phone: '9831122334', name: 'Shreya', address: '', gstin: '' });
		expect(start.sale.salesmanEmployeeId).toBe('emp_sohini');
		expect(desk.lines()).toEqual([]);
		// The next bill asks again who sold it.
		expect(desk.salesman()).toBeNull();
		expect(desk.billBuyer()).toBeNull();
		expect(notifier.showSuccess).toHaveBeenCalledWith('counter_sold');
		expect(gateway.print).toHaveBeenCalledWith('ord_1', 'roll80');
		expect(opened).toHaveLength(1);
	});

	it('keeps the bill when the popup is closed, and says when the print fails after a sale', async () => {
		const closed = setup({ answers: [undefined] });
		await settle(closed.fixture);
		closed.desk.toggle(true);
		closed.desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		closed.desk.setSalesman(SOHINI);
		await settle(closed.fixture);
		await closed.desk.takePayment();
		expect([closed.desk.lines().length, closed.desk.salesman()]).toEqual([1, SOHINI]);

		const noPrint = setup({
			answers: [sold],
			print: () => throwError(() => new Error('down')),
			methods: () => throwError(() => new Error('older API')),
		});
		await settle(noPrint.fixture);
		noPrint.desk.toggle(true);
		noPrint.desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		noPrint.desk.setSalesman(SOHINI);
		await settle(noPrint.fixture);
		await noPrint.desk.takePayment();
		expect(noPrint.notifier.showError).toHaveBeenCalledWith('counter_print_failed');
		expect(((noPrint.instance.start.mock.calls[0] as unknown[])[0] as CounterPaymentStart).methods).toBeNull();
	});
});

describe('one bill at the counter', () => {
	const sale = (call: unknown[] | undefined) => (call?.[0] as CounterPaymentStart).sale;

	it('keeps its own key each time Take payment opens, until it is sold or known to be made already', async () => {
		const { fixture, desk, instance } = setup({ answers: [undefined, undefined, undefined] });
		await settle(fixture);
		desk.toggle(true);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: true });
		desk.setSalesman(SOHINI);
		await settle(fixture);
		await desk.takePayment();
		// Closed without an answer: the same bill pressed again is the same sale, never a second one.
		instance.alreadyMade = () => true;
		await desk.takePayment();
		await desk.takePayment();
		const keys = (instance.start.mock.calls as unknown[][]).map((call) => sale(call).requestKey);
		expect(keys[0]).toMatch(/^counter-/);
		expect(keys[1]).toBe(keys[0]);
		// The pop-up said this bill was made already with other things on it: what is taken next is another bill.
		expect(keys[2]).not.toBe(keys[0]);
	});

	it('starts with nobody as the salesman at another shop’s counter', async () => {
		const { fixture, desk } = setup({ stores: [GAR, BAR], current: 'loc_gar' });
		desk.setSalesman(SOHINI);
		expect(desk.salesman()).toBeNull();
		await settle(fixture);
		desk.setSalesman(SOHINI);
		expect(desk.salesman()).toEqual(SOHINI);
		desk.picked.set('loc_bar');
		expect(desk.salesman()).toBeNull();
		desk.picked.set('loc_gar');
		expect(desk.salesman()).toEqual(SOHINI);
	});

	it('shows the round off the server worked out, and none on an empty bill or a whole one', async () => {
		let paise: number | undefined = -0.25;
		const { fixture, desk } = setup({
			quote: (write) => ({
				lines: write.lines.map(() => priced('X', 100.25)),
				taxableINR: 95.48,
				cgstINR: 2.39,
				sgstINR: 2.38,
				totalINR: 100,
				problems: [],
				roundOffINR: paise,
			}),
		});
		await settle(fixture);
		desk.toggle(true);
		expect(desk.roundOff()).toBeNull();
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await settle(fixture);
		expect(desk.roundOff()).toBe('− ₹0.25');
		paise = undefined;
		desk.change(desk.lines()[0]!.key, 1);
		await settle(fixture);
		expect(desk.roundOff()).toBeNull();
	});
});

describe('the Take payment popup (P2)', () => {
	const start = (patch: Partial<CounterPaymentStart> = {}): CounterPaymentStart => ({
		store: GAR,
		totalINR: 4000,
		taxableINR: 3809.52,
		gstINR: 190.48,
		pieces: 4,
		sale: {
			locationId: 'loc_gar',
			lines: [],
			buyer: { phone: '', name: '', address: '', gstin: '' },
			expectedTotalINR: 4000,
			salesmanEmployeeId: 'emp_sohini',
			requestKey: 'counter-9b1c',
		},
		...patch,
	});
	function popup(sell: () => unknown = () => of({ orderId: 'ord_1' })) {
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		const gateway = { sell: vi.fn(sell) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				CounterPayment,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: CounterGateway, useValue: gateway },
			],
		});
		const fixture = TestBed.createComponent(CounterPayment);
		fixture.detectChanges();
		return { fixture, page: fixture.componentInstance, modal, gateway };
	}

	it('starts in cash with the till open, else UPI, and works out the change', () => {
		const { fixture, page } = popup();
		expect(page.booksWords()).toBe('');
		expect(page.canTake()).toBe(false);
		page.start(start());
		fixture.detectChanges();
		expect([page.cash(), page.handed(), page.upi()]).toEqual(['4000.00', '4000.00', '']);
		expect(page.changeINR()).toBe(0);
		expect(fixture.nativeElement.textContent).toContain('counter_effect_cash');
		page.upi.set('1,500');
		page.cash.set('2500');
		page.handed.set('₹3,000');
		fixture.detectChanges();
		expect(page.changeINR()).toBe(500);
		expect(page.canTake()).toBe(true);
		expect(fixture.nativeElement.textContent).toContain('counter_effect_cash_change');
		page.handed.set('2000');
		expect(page.canTake()).toBe(false);
		page.handed.set('abc');
		expect(page.canTake()).toBe(false);
		// Anything that isn't a sum of money counts as nothing until it is fixed.
		expect([page.cashINR(), page.paidINR(), page.changeINR(), page.booksWords()]).toEqual([0, 0, 0, '']);

		const closedTill = popup();
		closedTill.page.start(start({ store: { ...GAR, sheetOpen: false } }));
		closedTill.fixture.detectChanges();
		expect([closedTill.page.upi(), closedTill.page.cash()]).toEqual(['4000.00', '']);
		expect(closedTill.page.canTake()).toBe(true);
		expect(closedTill.fixture.nativeElement.textContent).toContain('counter_effect_no_cash');
		expect(closedTill.fixture.nativeElement.textContent).toContain('counter_cash_sheet_closed');
		closedTill.page.cash.set('100');
		closedTill.page.upi.set('3900');
		closedTill.page.handed.set('100');
		expect(closedTill.page.canTake()).toBe(false);
	});

	it('refuses to start until the payments add up, and words the books both ways', () => {
		const { fixture, page } = popup();
		page.start(start());
		page.cash.set('100');
		fixture.detectChanges();
		expect(page.canTake()).toBe(false);
		expect(fixture.nativeElement.textContent).toContain('counter_payments_add_up');
		page.cash.set('');
		page.card.set('4000');
		expect(page.booksWords()).toBe('counter_effect_books');
		page.cash.set('x');
		expect(page.canTake()).toBe(false);
	});

	it('does nothing on Take while an amount isn’t money', async () => {
		const { page, gateway } = popup();
		page.start(start());
		page.upi.set('abc');
		await page.take();
		expect(gateway.sell).not.toHaveBeenCalled();
	});

	it('sells with the payments taken, the cash handed over and the print chosen, and closes with the sale', async () => {
		const { fixture, page, gateway, modal } = popup();
		await page.take();
		page.start(start());
		page.upi.set('1500');
		page.upiRef.set(' 409912345678 ');
		page.cash.set('2500');
		page.handed.set('3000');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#counter_print_a4') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await page.take();
		expect(gateway.sell).toHaveBeenCalledWith({
			...start().sale,
			payments: [
				{ method: 'upi', amountINR: 1500, reference: '409912345678' },
				{ method: 'cash', amountINR: 2500, reference: '' },
			],
			cashHandedINR: 3000,
			print: 'a4',
		});
		expect(modal.close).toHaveBeenCalledWith({ orderId: 'ord_1' });
		(fixture.nativeElement.querySelector('#counter_print_roll') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		expect(page.print()).toBe('roll80');
	});

	it('keeps a refusal in words and the popup open; card only sends no cash handed over', async () => {
		const { fixture, page, modal } = popup(() =>
			throwError(() => ({ error: { message: 'cash_receipt_over_limit' } })),
		);
		page.start(start({ store: { ...GAR, sheetOpen: false } }));
		page.upi.set('');
		page.card.set('4000');
		page.cardRef.set('AUTH1');
		await page.take();
		fixture.detectChanges();
		expect(page.problem()).toEqual({ key: 'counter_problem_cash_receipt_over_limit', params: {} });
		expect(modal.close).not.toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('reads typed rupees', () => {
		expect([rupeesTyped(''), rupeesTyped('₹ 1,234.50'), rupeesTyped('12.345'), rupeesTyped('-1')]).toEqual([
			0,
			1234.5,
			null,
			null,
		]);
	});
});

describe('the counter gateway', () => {
	it('calls each counter route', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(CounterGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/counter/`;
		const calls: [() => unknown, string, string][] = [
			[() => gateway.here(), 'GET', 'here'],
			[() => gateway.scan('TNT WHT'), 'GET', 'scan?code=TNT%20WHT'],
			[() => gateway.quote({} as never), 'POST', 'quote'],
			[() => gateway.sell({} as never), 'POST', 'sales'],
			[() => gateway.find('TI/26-27/000153'), 'GET', 'sales?number=TI/26-27/000153'],
			[() => gateway.bill('ord/1'), 'GET', 'sales/ord%2F1'],
			[() => gateway.exchange('ord/1', {} as never), 'POST', 'sales/ord%2F1/exchange'],
			[() => gateway.salesmen('loc_gar', ''), 'GET', 'salesmen?locationId=loc_gar'],
			[() => gateway.salesmen('loc_gar', 'soh'), 'GET', 'salesmen?locationId=loc_gar&q=soh'],
			[() => gateway.commission('loc_gar'), 'GET', 'commission?locationId=loc_gar'],
			[
				() => gateway.summary({ locationId: 'loc_gar', from: '2026-12-01', to: '2026-12-26' } as never),
				'GET',
				'summary?locationId=loc_gar&from=2026-12-01&to=2026-12-26',
			],
			[() => gateway.print('ord/1', 'roll80'), 'GET', 'sales/ord%2F1/print?paper=roll80'],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			http.expectOne((req) => req.method === method && req.urlWithParams === api + path).flush(
				path.includes('print') ? new Blob(['%PDF']) : {},
			);
		}
		http.verify();
	});

	it('puts counter refusals in words, naming the SKU or the role where there is one', () => {
		expect(counterProblemKey('counter_price_changed')).toEqual({
			key: 'counter_problem_counter_price_changed',
			params: {},
		});
		expect(counterProblemKey('cash_sheet_not_open')).toEqual({
			key: 'cash_problem_cash_sheet_not_open',
			params: {},
		});
		expect(counterProblemKey('counter_line_problem:out_of_stock:TNT')).toEqual({
			key: 'counter_problem_line_out_of_stock',
			params: { sku: 'TNT' },
		});
		expect(counterProblemKey('invoice_problem:hsn_missing:TNT')).toEqual({
			key: 'counter_problem_invoice_hsn_missing',
			params: { sku: 'TNT' },
		});
		expect(counterProblemKey('invoice_problem:no_location')).toEqual({
			key: 'counter_problem_invoice_no_location',
			params: { sku: '' },
		});
		expect(counterProblemKey('voucher_problem:role_not_mapped:upi_card_clearing')).toEqual({
			key: 'cash_problem_role',
			params: { role: 'upi_card_clearing' },
		});
		expect(counterProblemKey('voucher_problem:period_locked')).toEqual({
			key: 'accounts_problem_period_locked',
			params: {},
		});
		expect(counterProblemKey('a_code_with_no_words')).toEqual({
			key: 'cash_failed',
			params: { code: 'a_code_with_no_words' },
		});
	});
});
