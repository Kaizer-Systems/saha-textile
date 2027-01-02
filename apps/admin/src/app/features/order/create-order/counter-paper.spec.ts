import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { GeoGateway } from '@core/geo/geo.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { paperBook, paperBooks } from '@core/orders/paper-books.testing';
import { AuthStore } from '@core/state/auth.store';
import { LoaderStore } from '@core/state/loader.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CounterDesk } from './counter-desk';
import { CounterPaper } from './counter-paper';
import { CounterPayment, type CounterPaymentStart } from './counter-payment';
import { CreateOrder } from './create-order';

import type { AdminProductCard, CounterPaperPlan, CounterQuoteWrite } from '@saha-textile/contracts';

/**
 * A sale entered from a paper book (date rules, version 2, pictures 3 and 4, approved 26 Dec 2026), with the pictures'
 * example: leaf HB/0041 of 28 November, ₹5,250 in cash, entered on 14 December after November's GST return was filed.
 */

afterEach(() => setDateLanguage('en'));

const cards = signal<{ items: AdminProductCard[]; total: number } | undefined>(undefined);
vi.mock('@data-access/queries/category.queries', async () => {
	const { signal: make } = await import('@angular/core');
	return { injectCategoriesQuery: () => ({ data: make(undefined) }) };
});
vi.mock('@core/orders/orders.gateway', async (original) => {
	const { signal: make } = await import('@angular/core');
	return {
		...(await original<typeof import('@core/orders/orders.gateway')>()),
		injectAdminCardsQuery: () => ({ data: cards, isPending: () => false, isLoadingError: () => false }),
		injectAdminCartQuery: () => ({ data: make(undefined), isFetching: () => false }),
	};
});

const WORDS = { en: shippedWords('en', /./), bn: shippedWords('bn', /./) };
const language = (lang: 'en' | 'bn' = 'en') =>
	TranslocoTestingModule.forRoot({
		langs: { [lang]: WORDS[lang] },
		translocoConfig: { availableLangs: [lang], defaultLang: lang },
		preloadLangs: true,
	});
const GAR = { locationId: 'loc_gar', name: 'Gariahat store', place: 'Kolkata, West Bengal', sheetOpen: true };
const BAR = { locationId: 'loc_bar', name: 'Barasat store', place: 'Barasat, West Bengal', sheetOpen: true };
const SOHINI = { employeeId: 'emp_1', name: 'Sohini Pal', code: 'E015', designation: 'Sales' };
const LEAF = { bookId: 'pb_gar', leaf: '41', day: '2026-11-28' };
const PLAN: CounterPaperPlan = {
	number: 'HB/0041',
	booksOn: '2026-12-01',
	why: 'gst_filed',
	laterReturn: { month: '2026-12', filedOn: '2026-12-11' },
	repeat: null,
};
const SOLD = { orderId: 'ord_41', orderNumber: 'ST-41', invoiceId: 'ti_41', invoiceNumber: 'HB/0041', print: 'roll80' };
const tant = (over: Partial<AdminProductCard> = {}) =>
	({
		productId: 'p_tnt',
		title: 'Maroon Handloom Tant Saree',
		imageUrl: null,
		categoryIds: [],
		hasVariants: false,
		soldBy: 'piece',
		shortestCutTenths: null,
		// Sold on paper since: the shop's stock says none is left.
		stock: 0,
		retailINR: 5_500,
		isBundle: false,
		setsPossible: null,
		variantId: 'v_tnt',
		low: false,
		elsewhere: 0,
		onTheWay: 0,
		shipsFrom: null,
		price: 5_500,
		zonePrice: null,
		...over,
	}) as AdminProductCard;

function setup(
	options: {
		books?: ReturnType<typeof paperBook>[];
		stores?: (typeof GAR)[];
		current?: string | null;
		/** The server's answer about the leaf: its plan, or a refusal. */
		plan?: () => Partial<CounterPaperPlan> | { refused: unknown };
		problem?: string | null;
		/** Off sale by now: the server takes the item only when it is asked with the leaf. */
		offSale?: boolean;
		params?: Record<string, string>;
		sold?: object;
		lang?: 'en' | 'bn';
	} = {},
) {
	cards.set({ items: [tant()], total: 1 });
	const planned = () => {
		const answer = options.plan?.() ?? {};
		return 'refused' in answer ? answer : { ...PLAN, ...answer };
	};
	const leaf = vi.fn((write: CounterQuoteWrite) => {
		const answer = planned();
		return 'refused' in answer ? throwError(() => answer.refused) : of({ lines: [], paper: answer, of: write });
	});
	const quote = vi.fn((write: CounterQuoteWrite) => {
		const lines = write.lines.map((line, i) => ({
			lineId: `l${i}`,
			productId: line.productId,
			title: 'Maroon Handloom Tant Saree',
			sku: 'TANT-MAR-01',
			imageUrl: null,
			unitPriceINR: line.priceINR ?? 5_500,
			lineTotalINR: line.priceINR ?? 5_500,
			children: [],
			problem:
				options.offSale && !write.paper
					? 'unavailable'
					: options.problem === undefined
						? 'out_of_stock'
						: options.problem,
		}));
		const total = lines.reduce((sum, line) => sum + line.lineTotalINR, 0);
		return of({
			lines,
			taxableINR: total,
			cgstINR: 0,
			sgstINR: 0,
			totalINR: total,
			problems: [],
			addressLimitINR: null,
			...(write.paper ? { paper: planned() } : {}),
		});
	});
	const counter = {
		salesmen: vi.fn(() => of([SOHINI])),
		commission: vi.fn(() => of({ businessOn: false, shopOn: false, ruleSet: null })),
		here: vi.fn(() =>
			of({
				current: options.current === undefined ? 'loc_gar' : options.current,
				stores: options.stores ?? [GAR],
			}),
		),
		print: vi.fn(() => of(new Blob(['%PDF']))),
		quote,
		leaf,
	};
	const instance = { start: vi.fn(async () => undefined), alreadyMade: () => false };
	const modals = {
		open: vi.fn(() => ({
			componentInstance: instance,
			result: options.sold ? Promise.resolve(options.sold) : Promise.reject(new Error('dismissed')),
		})),
	};
	const books = paperBooks(...(options.books ?? [paperBook()]));
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CreateOrder, language(options.lang)],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { queryParamMap: convertToParamMap(options.params ?? {}) } },
			},
			{ provide: CounterGateway, useValue: counter },
			books.provider,
			dayRules('2026-12-14').provider,
			{ provide: PaymentMethodsGateway, useValue: { choices: () => of({ methods: [] }) } },
			{ provide: AdminCustomersGateway, useValue: {} },
			// The Add customer pop-up reads the countries we offer as soon as the card is drawn.
			{
				provide: GeoGateway,
				useValue: { countries: () => of({ version: 'v1', countries: [], notOffered: [] }) },
			},
			{
				provide: OrdersGateway,
				useValue: {
					currencies: () => of([{ code: 'INR', symbol: '₹', enabled: true, rateFromINR: 1 }]),
					searchCustomers: () => of([]),
				},
			},
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: LoaderStore, useValue: { status: () => false, buttonSpinner: () => false } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['cash.count', 'order.create']), hasPermission: () => true },
			},
		],
	});
	TestBed.inject(OrderDraftStore).clear();
	const fixture = TestBed.createComponent(CreateOrder);
	const desk = fixture.debugElement.injector.get(CounterDesk);
	const el = fixture.nativeElement as HTMLElement;
	const draw = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			TestBed.tick();
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	const type = (id: string, text: string) => {
		const box = el.querySelector(`#${id}`) as HTMLInputElement;
		box.value = text;
		box.dispatchEvent(new Event('input'));
	};
	return {
		fixture,
		desk,
		el,
		counter,
		books,
		modals,
		instance,
		notifier,
		draw,
		type,
		said: (id: string) => el.querySelector(`#${id}`)?.textContent?.replace(/\s+/g, ' ').trim(),
		/** The typing rests, the server is asked, and the screen says its answer. */
		rest: async () => {
			await draw();
			await new Promise((resolve) => setTimeout(resolve, 420));
			await draw();
		},
		flip: async (id: string) => {
			const box = el.querySelector(`#${id}`) as HTMLInputElement;
			box.checked = !box.checked;
			box.dispatchEvent(new Event('change'));
			await draw();
		},
	};
}
type Screen = ReturnType<typeof setup>;

/** Counter mode and "From a paper book" on, then the leaf's number and day. */
async function leafFilled(screen: Screen, { leaf = '41', day = '2026-11-28' } = {}) {
	await screen.draw();
	await screen.flip('counter_on');
	await screen.flip('counter_paper');
	screen.type('cp_leaf', leaf);
	screen.desk.paper.day.set(day);
	await screen.rest();
}
const button = ({ el }: Screen) => el.querySelector('#counter_take_payment') as HTMLButtonElement;

describe('"From a paper book" on Create order (date rules, version 2, picture 3)', () => {
	it('is offered at a shop with a book only, and puts the paper invoice’s card above "Sold by"', async () => {
		const none = setup({ books: [paperBook({ locationId: 'loc_bar' })] });
		await none.draw();
		expect(none.el.querySelector('#counter_paper')).toBeNull();
		await none.flip('counter_on');
		expect(none.books.list).toHaveBeenCalledOnce();
		expect(none.el.querySelector('#counter_paper')).toBeNull();

		const screen = setup();
		await screen.draw();
		// Nobody asked for the books while the order is an online one.
		expect(screen.books.list).not.toHaveBeenCalled();
		await screen.flip('counter_on');
		expect(screen.el.querySelector('#cp_card')).toBeNull();
		await screen.flip('counter_paper');
		const [card, soldBy] = [screen.el.querySelector('#cp_card'), screen.el.querySelector('#counter_sold_by')];
		expect(card!.compareDocumentPosition(soldBy!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(card!.textContent).toContain('The paper invoice');
		await screen.flip('counter_paper');
		expect(screen.el.querySelector('#cp_card')).toBeNull();
	});

	it('asks about the leaf once its number and day are there, and says where it goes', async () => {
		const screen = setup();
		await leafFilled(screen, { day: '' });
		expect(screen.said('cp_card')).toContain('Invoice HB/0041');
		expect(screen.counter.leaf).not.toHaveBeenCalled();
		screen.desk.paper.day.set('2026-11-28');
		await screen.rest();
		expect(screen.counter.leaf).toHaveBeenCalledExactlyOnceWith({ locationId: 'loc_gar', lines: [], paper: LEAF });
		expect([...screen.el.querySelectorAll('#cp_where .d-block')].map((line) => line.textContent?.trim())).toEqual([
			'Where this leaf goes',
			"Books: 1 Dec 2026, because November's GST return is filed. The entry still says sold on 28 Nov 2026.",
			"GST return: December's GSTR-1, as a missed invoice of 28 Nov 2026. November's was filed on 11 Dec 2026.",
		]);
		expect([screen.said('cp_problem'), screen.said('cp_repeat')]).toEqual([undefined, undefined]);
	});

	it('says only what moves: the books, the return, or nothing', async () => {
		const books = setup({ plan: () => ({ why: 'month_closed', laterReturn: null }) });
		await leafFilled(books);
		expect(books.said('cp_where')).toContain('because November is closed for staff');
		expect(books.said('cp_where')).not.toContain('GST return');
		const gst = setup({ plan: () => ({ booksOn: '2026-11-28', why: null }) });
		await leafFilled(gst);
		expect(gst.said('cp_where')).not.toContain('Books:');
		expect(gst.said('cp_where')).toContain("December's GSTR-1");
		const own = setup({ plan: () => ({ booksOn: '2026-11-28', why: null, laterReturn: null }) });
		await leafFilled(own);
		expect(own.el.querySelector('#cp_where')).toBeNull();
	});

	it('never asks about a day the box refuses, nor about a number still being typed', async () => {
		const screen = setup();
		await leafFilled(screen, { day: '2027-11-28' });
		expect(screen.counter.leaf).not.toHaveBeenCalled();
		screen.desk.paper.day.set('2026-11-28');
		screen.type('cp_leaf', '4');
		await screen.draw();
		screen.type('cp_leaf', '41');
		await screen.rest();
		expect(screen.counter.leaf.mock.calls.map(([write]) => write.paper?.leaf)).toEqual(['41']);
	});

	it('says why a leaf can’t be entered, keeps the bill priced, and holds the payment back', async () => {
		const refused = {
			error: {
				issues: [
					{ path: 'leaf', code: 'leaf_used', message: 'x', params: { number: 'HB/0041', order: 'ST-9' } },
				],
			},
		};
		const screen = setup({ plan: () => ({ refused }) });
		await leafFilled(screen);
		expect(screen.said('cp_problem')).toContain('ST-9');
		expect(screen.said('cp_problem')).not.toMatch(/leaf_used|{{/);
		expect(screen.el.querySelector('#cp_leaf')?.classList).toContain('is-invalid');
		await screen.desk.add(tant());
		screen.desk.setSalesman(SOHINI);
		await screen.rest();
		expect(screen.counter.quote).toHaveBeenCalled();
		expect(screen.counter.quote.mock.calls.every(([write]) => !write.paper)).toBe(true);
		expect(screen.desk.total()).toBe(5_500);
		expect(button(screen).disabled).toBe(true);
	});

	it('says so when no month can take the leaf yet', async () => {
		const screen = setup({ plan: () => ({ booksOn: null, why: 'month_locked', laterReturn: null }) });
		await leafFilled(screen);
		expect(screen.said('cp_problem')).toBeTruthy();
		expect(screen.said('cp_problem')).not.toMatch(/voucher_problem|{{/);
	});

	it('picks among several books, and starts with the shop’s only one', async () => {
		const screen = setup({
			books: [
				paperBook(),
				paperBook({ id: 'pb_2', prefix: 'HC/', firstNumber: 'HC/0001', lastNumber: 'HC/0100' }),
			],
		});
		await leafFilled(screen);
		expect(screen.counter.leaf).not.toHaveBeenCalled();
		const paper = screen.fixture.debugElement.query((node) => node.componentInstance instanceof CounterPaper)
			.componentInstance as CounterPaper;
		expect(paper.books()).toMatchObject([
			{ value: 'pb_gar', label: 'HB/0001 – HB/0100' },
			{ value: 'pb_2', label: 'HC/0001 – HC/0100' },
		]);
		screen.desk.paper.bookId.set('pb_2');
		await screen.rest();
		expect(screen.counter.leaf.mock.calls[0]?.[0].paper).toEqual({ ...LEAF, bookId: 'pb_2' });
	});

	it('opens at the book’s own shop with the leaf filled in, from the link of a missing leaf', async () => {
		const screen = setup({
			stores: [BAR, GAR],
			current: null,
			params: { paperBook: 'pb_gar', leaf: '42' },
		});
		await screen.draw();
		expect(screen.desk.store()?.locationId).toBe('loc_gar');
		expect(screen.said('cp_card')).toContain('Invoice HB/0042');
		const bare = setup({ params: { paperBook: 'pb_gar' } });
		await bare.draw();
		expect(bare.desk.paper.leaf()).toBe('');
	});

	it('has every sentence in Bengali too', async () => {
		setDateLanguage('bn');
		const screen = setup({ lang: 'bn', plan: () => ({ repeat: { number: 'TI/26-27/000153', orderId: 'ord_9' } }) });
		await leafFilled(screen);
		await screen.desk.add(tant());
		await screen.rest();
		expect(screen.el.textContent).not.toMatch(/\bcp_|{{/);
		expect(screen.said('cp_repeat')).toContain('28 নভেঃ 2026');
	});
});

describe('the leaf’s bill: its own prices, then how it was paid (picture 4)', () => {
	async function bill(options: Parameters<typeof setup>[0] = {}) {
		const screen = setup(options);
		await leafFilled(screen);
		(
			screen.el.querySelector(
				'app-order-product-card button.btn-theme, app-order-product-card button',
			) as HTMLElement
		).click();
		screen.desk.setSalesman(SOHINI);
		await screen.rest();
		return screen;
	}

	it('takes an item with no stock left, and waits for the price written on the leaf', async () => {
		const screen = await bill();
		expect(screen.desk.lines()).toHaveLength(1);
		const key = screen.desk.lines()[0]!.key;
		const box = screen.el.querySelector(`#cp_price_${key}`) as HTMLInputElement;
		expect([box.value, box.placeholder, box.getAttribute('aria-label')]).toEqual([
			'',
			'5,500',
			'Price on the leaf',
		]);
		expect(screen.el.textContent).toContain('Type the prices as written on the leaf.');
		// The customer has it: nothing tells the person to take it off the bill.
		expect(screen.el.textContent).not.toContain('Out of stock: remove it');
		expect(button(screen).disabled).toBe(true);
		screen.type(`cp_price_${key}`, '5250');
		await screen.draw();
		// What the server is asked about is not what stands in the box yet.
		expect(button(screen).disabled).toBe(true);
		await screen.rest();
		expect(screen.counter.quote.mock.lastCall?.[0]).toMatchObject({ lines: [{ priceINR: 5250 }], paper: LEAF });
		expect(button(screen).textContent).toContain('Enter how it was paid · ₹5,250');
		expect(button(screen).disabled).toBe(false);
		// An emptied box is no price, never a price of nothing: the server is asked without one.
		screen.type(`cp_price_${key}`, '');
		await screen.rest();
		expect(screen.desk.write()?.lines[0]).not.toHaveProperty('priceINR');
		expect(button(screen).disabled).toBe(true);
		// Any other sale of an item that isn't there waits, as before.
		await screen.flip('counter_paper');
		expect(screen.el.textContent).toContain('Out of stock: remove it');
		expect(screen.counter.quote.mock.lastCall?.[0].lines[0]).not.toHaveProperty('priceINR');
		expect(button(screen).disabled).toBe(true);
	});

	it('takes an item that is off sale by now, and says nothing of it before the leaf’s number is typed', async () => {
		const screen = setup({ offSale: true });
		await screen.draw();
		await screen.flip('counter_on');
		await screen.flip('counter_paper');
		await screen.desk.add(tant());
		screen.desk.setSalesman(SOHINI);
		screen.desk.paper.setPrice(screen.desk.lines()[0]!.key, '5250');
		await screen.rest();
		expect(screen.counter.quote.mock.lastCall?.[0]).not.toHaveProperty('paper');
		expect(screen.el.textContent).not.toContain('No longer on sale');
		expect(button(screen).disabled).toBe(true);
		screen.type('cp_leaf', '41');
		screen.desk.paper.day.set('2026-11-28');
		await screen.rest();
		expect(screen.counter.quote.mock.lastCall?.[0]).toMatchObject({ paper: LEAF });
		expect(screen.el.textContent).not.toContain('No longer on sale');
		expect(button(screen).disabled).toBe(false);
		// Without the paper book it is what it always was.
		await screen.flip('counter_paper');
		await screen.rest();
		expect(screen.el.textContent).toContain('No longer on sale: remove it.');
		expect(button(screen).disabled).toBe(true);
	});

	it('still waits for a line that can’t be sold at all, and while no month can take the leaf', async () => {
		for (const options of [
			{ problem: 'unavailable' },
			{ plan: () => ({ booksOn: null, why: 'gst_filed' as const, laterReturn: null }) },
		]) {
			const screen = await bill(options);
			screen.desk.paper.setPrice(screen.desk.lines()[0]!.key, '5250');
			await screen.rest();
			expect(button(screen).disabled).toBe(true);
		}
	});

	it('warns when another bill has the same shop, day and amount', async () => {
		const screen = await bill({ plan: () => ({ repeat: { number: 'TI/26-27/000153', orderId: 'ord_9' } }) });
		screen.desk.paper.setPrice(screen.desk.lines()[0]!.key, '5250');
		await screen.rest();
		expect(screen.said('cp_repeat')).toContain(
			'Bill TI/26-27/000153 has the same shop, day and amount: ₹5,250 on 28 Nov 2026.',
		);
		// Two real sales can be alike: it is a warning, never a refusal.
		expect(button(screen).disabled).toBe(false);
	});

	it('hands the pop-up the leaf, prints nothing, and is ready for the next leaf of the book', async () => {
		const screen = await bill({ sold: SOLD });
		screen.desk.paper.setPrice(screen.desk.lines()[0]!.key, '5250');
		await screen.rest();
		const asked = screen.counter.leaf.mock.calls.length;
		await screen.desk.takePayment();
		const start = (screen.instance.start.mock.calls[0] as unknown[])[0] as CounterPaymentStart;
		expect(start.sale).toMatchObject({
			lines: [{ productId: 'p_tnt', priceINR: 5250 }],
			expectedTotalINR: 5250,
			paper: { ...LEAF, booksOn: '2026-12-01' },
		});
		expect(start.leaf).toEqual({ day: '2026-11-28', plan: PLAN });
		expect(screen.notifier.showSuccess).toHaveBeenCalledWith('Sold: tax invoice HB/0041 issued.');
		expect(screen.counter.print).not.toHaveBeenCalled();
		await screen.rest();
		const { paper, lines } = screen.desk;
		expect([paper.on(), paper.book()?.id, paper.leaf(), paper.day(), paper.prices(), lines()]).toEqual([
			true,
			'pb_gar',
			'',
			'',
			{},
			[],
		]);
		// The books' counts are read again, and the used leaf is never asked about.
		expect(screen.books.list).toHaveBeenCalledTimes(2);
		expect(screen.counter.leaf).toHaveBeenCalledTimes(asked);
	});

	it('asks about the leaf again when the pop-up closes without a sale', async () => {
		let booksOn = '2026-12-01';
		const screen = await bill({ plan: () => ({ booksOn }) });
		screen.desk.paper.setPrice(screen.desk.lines()[0]!.key, '5250');
		await screen.rest();
		booksOn = '2027-01-01';
		await screen.desk.takePayment();
		await screen.rest();
		expect(screen.desk.lines()).toHaveLength(1);
		expect(screen.said('cp_where')).toContain('Books: 1 Jan 2027');
	});

	it('sells an ordinary bill as before once the switch is off', async () => {
		const screen = await bill({ problem: null, sold: SOLD });
		await screen.flip('counter_paper');
		await screen.rest();
		await screen.desk.takePayment();
		const start = (screen.instance.start.mock.calls[0] as unknown[])[0] as CounterPaymentStart;
		expect([start.leaf, start.sale.paper]).toEqual([undefined, undefined]);
		expect(screen.books.list).toHaveBeenCalledOnce();
	});
});

describe('how a leaf was paid (picture 4)', () => {
	function popup(over: Partial<CounterPaymentStart> = {}, sell: () => unknown = () => of(SOLD)) {
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		const gateway = { sell: vi.fn(sell) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [CounterPayment, language()],
			providers: [
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: CounterGateway, useValue: gateway },
			],
		});
		const fixture = TestBed.createComponent(CounterPayment);
		const start: CounterPaymentStart = {
			// Today's sheet isn't open: the cash was taken on 28 November.
			store: { ...GAR, sheetOpen: false },
			totalINR: 5_250,
			taxableINR: 5_000,
			gstINR: 250,
			pieces: 1,
			sale: {
				locationId: 'loc_gar',
				lines: [],
				buyer: { phone: '', name: '', address: '', gstin: '' },
				expectedTotalINR: 5_250,
				salesmanEmployeeId: 'emp_1',
				requestKey: 'counter-41',
				paper: { ...LEAF, booksOn: '2026-12-01' },
			},
			leaf: { day: '2026-11-28', plan: PLAN },
			...over,
		};
		fixture.componentInstance.start(start);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		return {
			fixture,
			page: fixture.componentInstance,
			modal,
			gateway,
			start,
			el,
			text: () => el.textContent?.replace(/\s+/g, ' ') ?? '',
		};
	}

	it('takes the cash of an earlier day without today’s sheet, and says what the leaf changes', async () => {
		const { page, gateway, modal, el, text, start } = popup();
		expect(el.querySelector('#counter_handed')).toBeNull();
		expect(el.querySelector('#counter_print_a4')).toBeNull();
		for (const words of [
			'How leaf HB/0041 was paid',
			'Counts on 28 Nov 2026, not today',
			'HB/0041 of 28 Nov 2026, as on the paper. No new number is given and nothing is printed.',
			"₹5,250 is cash of 28 Nov 2026. Today's cash sheet doesn't change.",
			"1 Dec 2026, because November's GST return is filed. The entry still says sold on 28 Nov 2026.",
			"December's GSTR-1, as a missed invoice of 28 Nov 2026. November's was filed on 11 Dec 2026.",
			'Enter leaf HB/0041',
		])
			expect(text()).toContain(words);
		expect(page.canTake()).toBe(true);
		await page.take();
		expect(gateway.sell).toHaveBeenCalledWith({
			...start.sale,
			payments: [{ method: 'cash', amountINR: 5_250, reference: '' }],
			cashHandedINR: 0,
			// Sent with every sale; a leaf's is never printed.
			print: 'roll80',
		});
		expect(modal.close).toHaveBeenCalledWith(SOLD);
	});

	it('takes the methods of Settings the same way, cash included', () => {
		const cash = {
			id: 'pm_cash',
			kind: 'cash',
			name: { en: 'Cash', bn: 'নগদ' },
			label: null,
			instruments: [],
			off: null,
		};
		const { page, text } = popup({ methods: [cash] as never });
		expect(page.entries()['pm_cash']?.amount).toBe('5250.00');
		expect(text()).toContain('Counts on 28 Nov 2026, not today');
		expect(page.canTake()).toBe(true);
	});

	it('leaves the books’ words as they are, and no line for the return, while the leaf’s own month takes it', () => {
		const { page, el, text } = popup({
			leaf: { day: '2026-11-28', plan: { ...PLAN, booksOn: '2026-11-28', why: null, laterReturn: null } },
		});
		expect(text()).toContain(page.booksWords());
		expect(el.querySelector('.ri-government-line')).toBeNull();
		page.cash.set('');
		page.upi.set('5250');
		expect(page.canTake()).toBe(true);
	});

	it('puts the cash of a leaf of today on today’s sheet, once that is open', () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-14T06:00:00.000Z') });
		try {
			const leaf = { day: '2026-12-14', plan: { ...PLAN, booksOn: '2026-12-14', why: null, laterReturn: null } };
			const shut = popup({ leaf });
			expect([shut.page.cash(), shut.page.upi()]).toEqual(['', '5250.00']);
			const open = popup({ leaf, store: GAR });
			expect(open.page.cash()).toBe('5250.00');
			expect(open.text()).toContain('today’s sheet');
			expect(open.text()).not.toContain("doesn't change");
			// The paper doesn't say how much was handed over, so it isn't asked.
			open.page.handed.set('');
			expect(open.page.canTake()).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps a refusal in the pop-up, in words', async () => {
		const moved = {
			error: {
				issues: [
					{
						path: 'paper',
						code: 'counter_paper_day_moved',
						message: 'counter_paper_day_moved',
						params: { day: '2027-01-01' },
					},
				],
			},
		};
		const { page, fixture, text, modal } = popup({}, () => throwError(() => moved));
		await page.take();
		fixture.detectChanges();
		expect(text()).toContain('The books take this leaf on 1 Jan 2027 now, not on the day shown before.');
		expect(modal.close).not.toHaveBeenCalled();
		// Someone else entered the leaf meanwhile: in the words of the book's own page, naming the order.
		const used = { path: 'leaf', code: 'leaf_used', message: 'x', params: { number: 'HB/0041', order: 'ST-9' } };
		const late = popup({}, () => throwError(() => ({ error: { issues: [used] } })));
		await late.page.take();
		late.fixture.detectChanges();
		expect(late.el.querySelector('.alert-danger')?.textContent).toMatch(/HB\/0041.*ST-9/);
	});
});
