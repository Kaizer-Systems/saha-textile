// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dayRules } from '@core/date-rules/day-rules.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderForm, lineFromOption, lineFromOrder, orderEstimate, type OrderFormLine } from './order-form';

import type { PurchaseItemOption, PurchaseOrderLine, PurchasePlace, TaxRuleEntry } from '@saha-textile/contracts';

const suppliers = signal<unknown>(undefined);
const h = vi.hoisted(() => ({
	settings: undefined as unknown,
	supplierQuery: null as null | (() => unknown),
	enabled: [] as Array<() => boolean>,
	/** §1: the reader's locations and the header's location. */
	places: [] as PurchasePlace[],
	current: null as string | null,
	/** RS-HSN-RATES of today as the API answers it: silk 5%; a garment 5% up to ₹2,500 and 18% above. */
	hsnRates: {
		entries: [
			{ code: '50', ratePercent: 5, from: '2017-07-01', to: null, hsnRate: null },
			{ code: '62', ratePercent: 5, from: '2025-09-22', to: null, hsnRate: { aboveINR: null, upToINR: 2_500 } },
			{ code: '62', ratePercent: 18, from: '2025-09-22', to: null, hsnRate: { aboveINR: 2_500, upToINR: null } },
		],
	} as unknown,
	queries: [] as Array<() => { queryKey: unknown[]; queryFn: () => unknown }>,
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (query: () => { queryKey: unknown[]; queryFn: () => unknown }) => {
		h.queries.push(query);
		return { data: () => h.hsnRates };
	},
}));
vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	const { signal: make } = await import('@angular/core');
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(make(h.places), make(h.current)) };
});
vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectSuppliersQuery: (query: () => unknown) => {
		h.supplierQuery = query;
		return { data: () => suppliers() };
	},
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectInventorySettingsQuery: (enabled: () => boolean) => {
		h.enabled.push(enabled);
		return { data: () => h.settings };
	},
}));

const place = (id: string, name: string, over: Partial<PurchasePlace> = {}): PurchasePlace => ({
	id,
	name,
	shortCode: id.slice(4, 7).toUpperCase(),
	address: '12 Jessore Road',
	city: 'Madhyamgram',
	stateCode: '19',
	pin: '700129',
	ownGstin: false,
	isDefault: false,
	...over,
});
const PLACES = [place('loc_bar', 'Barasat warehouse', { isDefault: true }), place('loc_mad', 'Madhyamgram store')];

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);

const option = (variantId: string, over: Partial<PurchaseItemOption> = {}) =>
	({
		productId: 'p1',
		variantId,
		sku: `SKU-${variantId}`,
		title: 'Red saree',
		optionsLabel: '',
		imageUrl: null,
		soldBy: 'piece',
		lastCostINR: 8600,
		hsnCode: '500720',
		supplierItemCode: null,
		...over,
	}) as PurchaseItemOption;

const orderLine = (over: Record<string, unknown> = {}) =>
	({
		lineId: 'pol_1',
		variantId: 'v1',
		productId: 'p1',
		sku: 'SKU-v1',
		title: 'Red saree',
		optionsLabel: '',
		soldBy: 'piece',
		lastCostINR: 8600,
		supplierItemCode: null,
		gstRatePct: 5,
		quantity: 6,
		agreedPriceINR: 9000,
		backorderLineIds: ['bol_1'],
		...over,
	}) as unknown as PurchaseOrderLine;

const order = (over: Record<string, unknown> = {}) => ({
	id: 'po_3',
	number: 'PO/26-27/000003',
	status: 'draft',
	supplierId: 'sup_1',
	expectedBy: '2026-12-01',
	deliverTo: 'Madhyamgram store\n12 Jessore Road',
	deliverToLocationId: 'loc_mad',
	noteToSupplier: null,
	internalNote: 'Pay on arrival',
	version: 2,
	lines: [orderLine()],
	...over,
});

interface Options {
	id?: string;
	query?: Record<string, string>;
	permissions?: string[];
	results?: unknown[];
	gateway?: Record<string, unknown>;
}

function form(options: Options = {}) {
	const results = [...(options.results ?? [])];
	const instance = { start: vi.fn(async () => undefined) };
	const modals = {
		open: vi.fn(() => {
			const next = results.shift();
			const result = next ? Promise.resolve(next) : Promise.reject(new Error('closed'));
			result.catch(() => undefined);
			return { componentInstance: instance, result };
		}),
	};
	const gateway = {
		order: vi.fn(() => of(order())),
		supplier: vi.fn((id: string) =>
			id === 'sup_gone'
				? throwError(() => new Error('gone'))
				: of({ id, legalName: 'Tant Ghar', email: 'o@t.test' }),
		),
		saveOrder: vi.fn((_id: string | null, _body: unknown) => of(order({ id: 'po_9', number: 'PO/9' }))),
		...options.gateway,
	};
	const router = { navigate: vi.fn() };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const queries = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			dayRules(istDay(new Date())).provider,
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: {
						paramMap: convertToParamMap(options.id ? { id: options.id } : {}),
						queryParamMap: convertToParamMap(options.query ?? {}),
					},
				},
			},
			{ provide: Router, useValue: router },
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: QueryClient, useValue: queries },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['setting.index']) } },
		],
	});
	TestBed.overrideComponent(OrderForm, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderForm);
	fixture.detectChanges();
	return { page: fixture.componentInstance, fixture, gateway, modals, instance, router, notifier, queries };
}
const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

afterEach(() => {
	suppliers.set(undefined);
	h.settings = undefined;
	h.supplierQuery = null;
	h.enabled = [];
	h.places = [];
	h.current = null;
});

describe('a purchase order’s form (po02): the last cases', () => {
	it('reads today’s GST rates for its estimate, and estimates no GST until they are read', async () => {
		h.queries = [];
		const rates = h.hsnRates;
		h.hsnRates = undefined;
		const hsnRates = vi.fn((_on: string) => of({ entries: [] }));
		const { page } = form({ gateway: { hsnRates } });
		const query = h.queries[0]!();
		await query.queryFn();
		expect(query.queryKey).toEqual(['gst-hsn-rates', page.today]);
		expect(hsnRates).toHaveBeenCalledWith(page.today);
		const line = { ...lineFromOption(option('v1'), 1, null), price: '1000' };
		page.lines.set([line]);
		const without = page.estimate();
		h.hsnRates = rates;
		expect(without).toEqual(orderEstimate([line], [], page.today));
		expect(without).not.toEqual(orderEstimate([line], (rates as { entries: TaxRuleEntry[] }).entries, page.today));
	});

	it('lines from an item or a saved order line, and an estimate that skips unfinished lines', () => {
		expect(lineFromOption(option('m', { soldBy: 'metre', lastCostINR: null }), null, null)).toMatchObject({
			quantity: '',
			price: '',
		});
		expect(lineFromOption(option('m', { soldBy: 'metre' }), 15, null)).toMatchObject({
			quantity: '1.5',
			price: '8600',
		});
		expect(lineFromOrder(orderLine({ soldBy: 'metre', quantity: 25, backorderLineIds: undefined }))).toMatchObject({
			quantity: '2.5',
			backorderLineIds: [],
		});
		expect(
			orderEstimate(
				[
					lineFromOption(option('a'), 2, 100),
					{ ...lineFromOption(option('b'), 1, 100), price: 'abc' },
					{ ...lineFromOption(option('c'), null, 100) },
				],
				(h.hsnRates as { entries: TaxRuleEntry[] }).entries,
				'2026-12-24',
			),
		).toEqual({ linesINR: 200, gstINR: 10, totalINR: 210, rates: [5] });
	});

	it('estimates GST at the rate of each item’s own HSN at its price, and leaves an unknown price blank', () => {
		const rates = (h.hsnRates as { entries: TaxRuleEntry[] }).entries;
		const kurta = (price: number) => lineFromOption(option('k', { hsnCode: '621142' }), 1, price);
		const estimate = (...lines: OrderFormLine[]) => orderEstimate(lines, rates, '2026-12-24');
		expect(estimate(kurta(2_500))).toEqual({ linesINR: 2_500, gstINR: 125, totalINR: 2_625, rates: [5] });
		expect(estimate(kurta(2_501))).toEqual({ linesINR: 2_501, gstINR: 450.18, totalINR: 2_951.18, rates: [18] });
		expect(estimate(kurta(1_000), kurta(3_000)).rates).toEqual([5, 18]);
		// No HSN on the item: no GST in the estimate, and the rate the order was saved with where it has one.
		const bare = lineFromOption(option('n', { hsnCode: null }), 1, 100);
		expect(estimate(bare)).toEqual({ linesINR: 100, gstINR: 0, totalINR: 100, rates: [] });
		expect(estimate({ ...bare, savedRatePct: 12 })).toMatchObject({ gstINR: 12, rates: [12] });

		const unpriced = lineFromOrder(orderLine({ agreedPriceINR: null, lastCostINR: null, gstRatePct: null }));
		expect(unpriced).toMatchObject({ price: '', productHsn: null, savedRatePct: null });
		expect(estimate(unpriced)).toEqual({ linesINR: 0, gstINR: 0, totalINR: 0, rates: [] });
	});

	it('a new order: header problems, Deliver to from the settings’ default, and suppliers to pick from', () => {
		h.settings = { defaultDeliverToLocationId: 'loc_mad' };
		h.places = PLACES;
		const { page, fixture } = form();
		expect(h.enabled.map((enabled) => enabled())).toEqual([true]);
		// §1 (7 Dec 2026): one of the reader's locations, its address printed on the order.
		expect(page.deliverToLocationId()).toBe('loc_mad');
		expect(page.deliverAddress()).toBe('12 Jessore Road, Madhyamgram, West Bengal 700129');
		expect(page.places.fixed()).toBe(false);
		page.deliverToLocationId.set('');
		page.expectedBy.set('');
		expect(page.headerProblems()).toEqual([
			'po_supplier_required',
			'po_expected_required',
			'po_deliver_to_required',
		]);
		expect(page.canSave()).toBe(false);
		expect(h.supplierQuery?.()).not.toHaveProperty('q');
		page.searchSuppliers({ search: 'tant' } as never);
		expect(h.supplierQuery?.()).toMatchObject({ q: 'tant' });
		page.searchSuppliers({ search: undefined } as never);
		suppliers.set({
			items: [
				{ id: 'sup_1', legalName: 'Tant Ghar', shortName: 'TG', active: true },
				{ id: 'sup_off', legalName: 'Old Looms', shortName: '', active: false },
			],
		});
		fixture.detectChanges();
		page.chooseSupplier({ value: 'sup_off' } as never);
		expect(page.supplierOptions().map((row) => row.label)).toEqual(['TG', 'Old Looms']);
		suppliers.set({ items: [] });
		fixture.detectChanges();
		expect(page.supplierOptions()).toEqual([{ value: 'sup_off', label: 'Old Looms' }]);
		page.chooseSupplier({ value: 'sup_off' } as never);
		page.chooseSupplier({ value: 7 } as never);
		expect(page.supplierId()).toBe('');
		page.cancel();
	});

	it('without the settings, Deliver to starts at the header’s location; with no location, nothing is offered', () => {
		h.places = PLACES;
		h.current = 'loc_mad';
		expect(form({ permissions: [] }).page.deliverToLocationId()).toBe('loc_mad');
		h.places = [];
		const { page, router } = form({ permissions: [] });
		expect([page.deliverToLocationId(), page.deliverAddress()]).toEqual(['', '']);
		expect(page.supplierOptions()).toEqual([]);
		page.cancel();
		expect(router.navigate).toHaveBeenCalledWith(['/purchase-orders']);
	});

	it('opens a draft made before §1 at the default deliver-to, and one made after at its own place', async () => {
		h.places = PLACES;
		h.settings = { defaultDeliverToLocationId: 'loc_bar' };
		const old = form({ id: 'po_3', gateway: { order: vi.fn(() => of(order({ deliverToLocationId: null }))) } });
		await settle();
		old.fixture.detectChanges();
		expect(old.page.deliverToLocationId()).toBe('loc_bar');
		const placed = form({ id: 'po_3' });
		await settle();
		expect(placed.page.deliverToLocationId()).toBe('loc_mad');
	});

	it('starts with the supplier named in the address, ignoring one it cannot find', async () => {
		const named = form({ query: { supplier: 'sup_1' } });
		await settle();
		expect([named.page.supplierId(), named.page.supplier()?.legalName]).toEqual(['sup_1', 'Tant Ghar']);
		const unknown = form({ query: { supplier: 'sup_gone' } });
		await settle();
		expect(unknown.page.supplierId()).toBe('');
	});

	it('opens a draft (even when its supplier cannot be read), a sent order on its page, and says why one cannot', async () => {
		const draft = form({ id: 'po_3', gateway: { supplier: vi.fn(() => throwError(() => new Error('gone'))) } });
		await settle();
		expect([draft.page.noteToSupplier(), draft.page.internalNote(), draft.page.lines()[0]?.quantity]).toEqual([
			'',
			'Pay on arrival',
			'6',
		]);
		expect(draft.page.supplier()).toBeNull();
		draft.page.cancel();
		expect(draft.router.navigate).toHaveBeenCalledWith(['/purchase-orders', 'po_3']);
		const sent = form({
			id: 'po_3',
			gateway: { order: vi.fn(() => of(order({ status: 'sent' }))) },
		});
		const bare = form({
			id: 'po_3',
			gateway: { order: vi.fn(() => of(order({ noteToSupplier: 'Pairs', internalNote: null }))) },
		});
		await settle();
		expect([bare.page.noteToSupplier(), bare.page.internalNote()]).toEqual(['Pairs', '']);
		expect(sent.router.navigate).toHaveBeenCalledWith(['/purchase-orders', 'po_3'], { replaceUrl: true });
		const failing = form({ id: 'po_3', gateway: { order: vi.fn(() => throwError(() => new Error('down'))) } });
		await settle();
		expect(failing.notifier.showError).toHaveBeenCalledWith('purchasing_action_failed');
		await failing.page.reload();
		await draft.page.reload();
		expect(draft.gateway.order).toHaveBeenCalledTimes(2);
	});

	it('adds an item again as one more piece or 0.1 m, and merges what the grid picks', async () => {
		const { page } = form({
			results: [
				undefined,
				[
					{ option: option('v1'), units: 4, priceINR: 9100 },
					{ option: option('v2'), units: 1, priceINR: 500 },
				],
			],
		});
		page.addOption(option('v1'));
		page.addOption(option('v1'));
		page.addOption(option('m', { soldBy: 'metre' }));
		page.addOption(option('m', { soldBy: 'metre' }));
		page.setLine(0, 'quantity', 'x');
		page.addOption(option('v1'));
		expect(page.lines().map((line) => line.quantity)).toEqual(['1', '2.0']);
		await page.openGrid(option('v1'));
		await page.openGrid(option('v1'));
		expect(page.lines().map((line) => [line.variantId, line.quantity])).toEqual([
			['v1', '4'],
			['m', '2.0'],
			['v2', '1'],
		]);
		page.setLine(2, 'price', 'abc');
		expect(page.lineProblems()).toEqual([null, null, 'payment_amount_invalid']);
		expect(page.lineValue(page.lines()[2] as never)).toBeNull();
		expect(page.lineValue(page.lines()[1] as never)).toBe(17200);
		expect(page.lineValue(page.lines()[0] as never)).toBe(36400);
		page.setLine(2, 'quantity', '1.5');
		page.setLine(1, 'quantity', '0');
		page.addOption(option('v4'));
		page.setLine(3, 'quantity', '');
		expect(page.lineProblems()).toEqual([null, 'qty_required', 'qty_whole_pieces', 'qty_required']);
		expect(page.body().lines.map((line) => [line.quantity, line.agreedPriceINR])).toEqual([
			[4, 9100],
			[0, 8600],
			[0, null],
			[0, 8600],
		]);
		page.removeLine(3);
		expect(page.estimate().rates).toEqual([5]);
	});

	describe('saving and sending', () => {
		const ready = (page: OrderForm) => {
			page.supplierId.set('sup_1');
			page.deliverToLocationId.set('loc_mad');
			page.addOption(option('v1'));
		};

		it('a new order saves, says so and moves to its address; a saved one saves quietly with its version', async () => {
			const { page, gateway, notifier, router, queries } = form();
			await page.save();
			expect(gateway.saveOrder).not.toHaveBeenCalled();
			ready(page);
			page.noteToSupplier.set(' Please pack in pairs ');
			expect(await page.save()).toMatchObject({ id: 'po_9' });
			expect(gateway.saveOrder).toHaveBeenCalledWith(
				null,
				expect.objectContaining({
					deliverToLocationId: 'loc_mad',
					noteToSupplier: 'Please pack in pairs',
					internalNote: null,
				}),
			);
			expect(notifier.showSuccess).toHaveBeenCalledWith('po_saved:{"number":"PO/9"}');
			expect(router.navigate).toHaveBeenCalledWith(['/purchase-orders', 'po_9', 'edit'], { replaceUrl: true });
			expect([page.id(), queries.invalidateQueries.mock.calls.length]).toEqual(['po_9', 1]);
			await page.save(true);
			expect(gateway.saveOrder).toHaveBeenLastCalledWith('po_9', expect.objectContaining({ version: 2 }));
			expect(gateway.saveOrder.mock.calls[1]?.[1]).toMatchObject({
				lines: [expect.objectContaining({ lineId: 'pol_1' })],
			});
			expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
			expect(router.navigate).toHaveBeenCalledTimes(1);
		});

		it('another admin saving first is shown on the form; other refusals as a message', async () => {
			const conflict = { status: 409, error: { issues: [{ code: 'x', message: 'Saved by Asha' }] } };
			const saveOrder = vi
				.fn()
				.mockReturnValueOnce(throwError(() => conflict))
				.mockReturnValueOnce(throwError(() => conflict))
				.mockReturnValueOnce(throwError(() => new Error('down')));
			const { page, notifier } = form({ gateway: { saveOrder } });
			ready(page);
			// A new order has nothing to read again, so its message offers no such link.
			expect(await page.save()).toBeNull();
			expect(page.conflict()).toBeNull();
			expect(notifier.showError).toHaveBeenLastCalledWith('Saved by Asha');
			page.order.set(order({ id: 'po_9' }) as never);
			expect(await page.save()).toBeNull();
			expect(page.conflict()).toBe('Saved by Asha');
			await page.save();
			expect(notifier.showError).toHaveBeenLastCalledWith('purchasing_action_failed');
			expect(page.saving()).toBe(false);
		});

		it('Send saves first when needed, then the send popup; sent goes to the order page, closed does nothing', async () => {
			const sent = order({ id: 'po_9', number: 'PO/9', status: 'sent' });
			const { page, fixture, instance, notifier, router, gateway } = form({ results: [undefined, sent] });
			await page.send();
			expect(instance.start).not.toHaveBeenCalled();
			suppliers.set({
				items: [{ id: 'sup_1', legalName: 'Tant Ghar', shortName: '', active: true, email: 'o@t.test' }],
			});
			fixture.detectChanges();
			ready(page);
			await page.send();
			expect(instance.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'po_9' }), 'o@t.test');
			expect(router.navigate).not.toHaveBeenCalledWith(['/purchase-orders', 'po_9']);
			page.supplierId.set('sup_x');
			page.dirty.set(false);
			await page.send();
			expect(gateway.saveOrder).toHaveBeenCalledTimes(1);
			expect(instance.start).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'po_9' }), null);
			expect(notifier.showSuccess).toHaveBeenCalledWith('po_sent:{"number":"PO/9"}');
			expect(router.navigate).toHaveBeenLastCalledWith(['/purchase-orders', 'po_9']);
		});
	});
});
