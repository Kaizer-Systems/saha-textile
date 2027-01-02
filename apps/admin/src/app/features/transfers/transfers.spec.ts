import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { TRANSFER_CHIPS as CONTRACT_CHIPS } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { optionsOf } from '@shared/ui/select/select.testing';

import { RequestPopup } from './request-popup';
import { STOCK_CHIPS, StockByLocationPage } from './stock-by-location';
import { quantityText, TRANSFER_CHIPS } from './transfer-format';
import { TransferPage } from './transfer-page';
import { TransfersListPage } from './transfers-list';
import transferRoutes from './transfers.routes';

import type { DateBoundsQuery } from '@saha-textile/contracts';

/** Stock transfers in the admin (accounts brief N1–N6). */

const opened: Blob[] = [];
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	openPdf: (blob: Blob) => void opened.push(blob),
}));
afterEach(() => {
	opened.length = 0;
});

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

/** The search box asks once typing pauses. */
const typingPause = () => new Promise((resolve) => setTimeout(resolve, 350));

function mount<T>(
	component: Type<T>,
	gateway: Record<string, unknown>,
	options: { id?: string; answers?: unknown[]; permissions?: string[] } = {},
) {
	const queue = [...(options.answers ?? [])];
	const instance = { start: vi.fn() };
	const modals = {
		open: vi.fn(() => {
			const answer = queue.shift();
			return {
				componentInstance: instance,
				result: answer === undefined ? Promise.reject(new Error('closed')) : Promise.resolve(answer),
				close: vi.fn(),
				dismiss: vi.fn(),
			};
		}),
	};
	const router = { navigate: vi.fn(async () => true) };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^unit_metres$/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: TransfersGateway, useValue: gateway },
			{ provide: DateRulesGateway, useValue: { bounds: eWayTimes } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: router },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(
						options.permissions ?? ['transfer.create', 'transfer.manage', 'transfer.index'],
					),
				},
			},
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})) },
			},
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, modals, instance, router, notifier };
}

/** It is 1 Dec 2026, 4:30 pm in India by the API's clock: an e-way bill was made by then, and ends when it likes. */
const AS_OF = '2026-12-01T11:00:00.000Z';
const eWayTimes = (query: DateBoundsQuery) =>
	dayLimits('2026-12-01', {
		asOf: AS_OF,
		last: query.field === 'transfer.ewayBillMadeAt' ? { on: AS_OF, why: 'after_today' } : null,
	}).provider.useValue.bounds(query);
const line = (id: string, patch: Record<string, unknown> = {}) => ({
	lineId: id,
	variantId: `v_${id}`,
	productId: `p_${id}`,
	sku: id.toUpperCase(),
	title: `Item ${id}`,
	hsn: '5007',
	soldBy: 'piece',
	quantity: 2,
	packed: 0,
	arrived: null,
	damaged: null,
	note: '',
	drawn: [],
	valueINR: null,
	holdId: null,
	...patch,
});
const view = (patch: Record<string, unknown> = {}) => ({
	id: 'tr1',
	number: 'TR/26-27/000018',
	status: 'packing',
	fromLocationId: 'loc_bar',
	toLocationId: 'loc_gar',
	fromName: 'Barasat',
	toName: 'Gariahat',
	pieces: 4,
	lines: [line('a'), line('m', { soldBy: 'metre', quantity: 20 })],
	neededBy: null,
	forOrderId: null,
	forOrderNumber: null,
	note: 'Customer waiting',
	crossGstin: false,
	sealNumber: '',
	boxes: null,
	photoAssetIds: ['ast_0'],
	vehicle: '',
	ewayBillNumber: null,
	challanNumber: null,
	branchInvoice: null,
	valueINR: 0,
	short: null,
	rejectReason: null,
	undo: null,
	backOf: null,
	sentBackBy: [],
	voucherIds: [],
	timeline: [{ status: 'requested', at: '2026-11-21T05:00:00.000Z', by: 'u', byName: null }],
	requestedBy: 'u',
	version: 1,
	createdAt: '2026-11-21T05:00:00.000Z',
	updatedAt: '2026-11-21T05:00:00.000Z',
	may: { decide: false, pack: true, receive: false, cancel: true },
	ewayBillFromINR: 50_000,
	ewayBillNeeded: false,
	asOf: AS_OF,
	estimatedValueINR: 46_200,
	...patch,
});

describe('the transfers list (N3)', () => {
	it('lists by chip and period with each row’s route, value and document, and opens a row', async () => {
		const rows = [
			view({ status: 'in_transit', valueINR: 46_200, challanNumber: 'DC/26-27/000031' }),
			view({ id: 'tr2', status: 'requested', valueINR: 0 }),
			view({ id: 'tr3', status: 'received', valueINR: 10, branchInvoice: { number: 'TI/26-27/000300' } }),
		];
		const gateway = { list: vi.fn(() => of({ items: rows, total: 3, counts: { all: 3, requested: 1 } })) };
		const { fixture, page, router } = mount(TransfersListPage, gateway);
		await settle(fixture);
		const data = page.tableConfig().data;
		expect(data.map((r) => [r['routeText'], r['valueText'], r['documentText']])).toEqual([
			['Barasat → Gariahat', '₹46,200', 'DC/26-27/000031'],
			['Barasat → Gariahat', '—', '—'],
			['Barasat → Gariahat', '₹10', 'TI/26-27/000300'],
		]);
		page.setChip('in_transit');
		page.setPeriod({ period: 'last_month' } as never);
		page.onTableChange({ search: ' DC ', page: 2, paginate: 500 });
		await settle(fixture);
		expect(gateway.list).toHaveBeenLastCalledWith(
			expect.objectContaining({ chip: 'in_transit', search: 'DC', page: 2, pageSize: 100 }),
		);
		page.onTableChange(undefined);
		expect(page.query()).toMatchObject({ page: 1, pageSize: 30 });
		page.onAction({ actionToPerform: 'view', data: data[0] } as never);
		page.onAction({ actionToPerform: 'other', data: data[0] } as never);
		page.onAction({ actionToPerform: 'view' } as never);
		expect(router.navigate).toHaveBeenCalledTimes(1);
		expect(router.navigate).toHaveBeenCalledWith(['/transfers', 'tr1']);
		const empty = mount(TransfersListPage, { list: vi.fn(() => of(undefined)) });
		expect(empty.page.tableConfig().total).toBe(0);
	});
});

describe('stock by location (N1) and a request (N2)', () => {
	const stock = {
		here: 'loc_gar',
		reach: [] as string[],
		ewayBillFromINR: 50_000,
		locations: [
			{ id: 'loc_gar', name: 'Gariahat' },
			{ id: 'loc_bar', name: 'Barasat' },
		],
		items: [
			{
				variantId: 'v_kan',
				productId: 'p_kan',
				sku: 'KAN',
				title: 'Kanchipuram',
				soldBy: 'piece',
				byLocation: { loc_gar: { onHand: 0, free: 0 }, loc_bar: { onHand: 3, free: 2 } },
				inTransit: 1,
				total: 4,
			},
			{
				variantId: 'v_mul',
				productId: 'p_mul',
				sku: 'MUL',
				title: 'Mulmul',
				soldBy: 'metre',
				byLocation: { loc_bar: { onHand: 425, free: 400 } },
				inTransit: 0,
				total: 425,
			},
		],
		total: 60,
	};

	it('shows each location’s stock, the chip’s first, pages and filters, and asks for stock from a row or the header', async () => {
		const gateway = { stock: vi.fn(() => of(stock)) };
		const { fixture, page, modals, instance } = mount(StockByLocationPage, gateway, { answers: [{ id: 'tr9' }] });
		await page.request(null);
		expect(modals.open).not.toHaveBeenCalled();
		await settle(fixture);
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('tr_you');
		expect(text).toContain('42.5 m');
		page.setChip('low');
		page.find('kan');
		await typingPause();
		await settle(fixture);
		expect(gateway.stock).toHaveBeenLastCalledWith({ chip: 'low', page: 1, pageSize: 25, search: 'kan' });
		(fixture.nativeElement.querySelector('#tr_request_any') as HTMLButtonElement).click();
		await settle(fixture);
		expect(instance.start).toHaveBeenCalledWith({ view: stock, item: null, mode: 'request' });
		await page.request(stock.items[0] as never);
		expect(instance.start).toHaveBeenLastCalledWith({ view: stock, item: stock.items[0], mode: 'request' });
		// Nobody works at a location here, so there is nothing to send from.
		expect(fixture.nativeElement.querySelector('#tr_send_any')).toBeNull();
		expect(page.text(15, 'metre')).toBe('1.5 m');
		expect(STOCK_CHIPS).toEqual(['all', 'low', 'out']);
		const none = mount(StockByLocationPage, { stock: vi.fn(() => of({ ...stock, items: [], total: 0 })) });
		await settle(none.fixture);
		expect(none.fixture.nativeElement.textContent).toContain('tr_stock_none');
	});

	it('picks the item, the location for it and the one with most free, and sends the request', async () => {
		const request = vi.fn(() => of({ id: 'tr9' }));
		const { fixture, page } = mount(RequestPopup, { request });
		const modal = TestBed.inject(NgbActiveModal) as unknown as { close: ReturnType<typeof vi.fn> };
		expect(page.sources()).toEqual([]);
		expect(page.text(3)).toBe('3');
		// The reader works at Gariahat and asks Barasat.
		page.start({ view: { ...stock, reach: ['loc_gar'] } as never, item: stock.items[1] as never });
		fixture.detectChanges();
		expect([page.variantId(), page.to(), page.from(), page.quantity()]).toEqual([
			'v_mul',
			'loc_gar',
			'loc_bar',
			10,
		]);
		// "For" lists only the reader's own locations (brief "Locations, refunds and money from abroad" §3).
		const forOptions = fixture.nativeElement.querySelector('#tr_to') as HTMLElement;
		expect(optionsOf(forOptions).map((option) => option.value)).toEqual(['', 'loc_gar']);
		expect(page.sources()).toEqual([{ id: 'loc_bar', name: 'Barasat', free: 400 }]);
		expect(page.text(15)).toBe('1.5 m');
		page.variantId.set('v_kan');
		page.quantity.set(2);
		page.neededBy.set('2026-11-25');
		page.note.set(' For Siliguri ');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_send') as HTMLButtonElement).click();
		await settle(fixture);
		expect(request).toHaveBeenCalledWith({
			fromLocationId: 'loc_bar',
			toLocationId: 'loc_gar',
			lines: [{ variantId: 'v_kan', quantity: 2 }],
			neededBy: '2026-11-25',
			forOrderId: null,
			note: 'For Siliguri',
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'tr9' });
	});

	it('waits for a sender, takes the first item from the header, and keeps a refusal in words', async () => {
		const refused = vi.fn(() => throwError(() => ({ error: { message: 'transfer_not_enough_stock:KAN' } })));
		const { page } = mount(RequestPopup, { request: refused });
		page.start({ view: { ...stock, here: null } as never, item: null });
		expect([page.variantId(), page.to()]).toEqual(['v_kan', '']);
		expect(page.ready()).toBe(false);
		await page.send();
		expect(refused).not.toHaveBeenCalled();
		page.to.set('loc_gar');
		page.from.set('loc_bar');
		await page.send();
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_not_enough_stock', params: { sku: 'KAN' } });
		page.neededBy.set('');
		const empty = mount(RequestPopup, { request: refused });
		empty.page.start({ view: { ...stock, here: 'loc_gar', items: [] } as never, item: null });
		expect([empty.page.variantId(), empty.page.from()]).toEqual(['', '']);
		const lone = mount(RequestPopup, { request: refused });
		lone.page.start({
			view: {
				...stock,
				here: 'loc_gar',
				reach: ['loc_gar'],
				locations: [
					{ id: 'loc_gar', name: 'G' },
					{ id: 'loc_x', name: 'X' },
				],
			} as never,
			item: null,
		});
		expect(lone.page.sources()).toEqual([{ id: 'loc_x', name: 'X', free: 0 }]);
		// The header on a location the reader doesn't work at: "for" is their own first location.
		const away = mount(RequestPopup, { request: refused });
		away.page.start({ view: { ...stock, here: 'loc_bar', reach: ['loc_gar'] } as never, item: null });
		expect(away.page.to()).toBe('loc_gar');
	});
});

describe('sending stock without being asked (revision 6, C1)', () => {
	const place = (id: string, name: string, stateCode: string, gstRegistrationId: string | null) => ({
		id,
		name,
		stateCode,
		gstRegistrationId,
	});
	const stock = {
		here: 'loc_bar',
		reach: ['loc_gar', 'loc_bar'],
		ewayBillFromINR: 50_000,
		locations: [
			place('loc_gar', 'Gariahat', '19', 'reg_wb'),
			place('loc_bar', 'Barasat', '19', 'reg_wb'),
			place('loc_wb2', 'Studio', '19', 'reg_wb2'),
			place('loc_od', 'Bhubaneswar', '21', 'reg_od'),
			place('loc_od0', 'Puri pop-up', '21', null),
			place('loc_pop', 'Pop-up', '19', null),
		],
		items: [
			{
				variantId: 'v_kan',
				productId: 'p_kan',
				sku: 'KAN',
				title: 'Kanchipuram',
				soldBy: 'piece',
				byLocation: { loc_bar: { onHand: 3, free: 2 } },
				inTransit: 0,
				total: 3,
			},
		],
		total: 1,
	};

	it('opens Send stock for someone who works at a location, and goes to the sent transfer', async () => {
		const gateway = { stock: vi.fn(() => of(stock)) };
		const { fixture, instance, router } = mount(StockByLocationPage, gateway, { answers: [{ id: 'tr9' }] });
		await settle(fixture);
		(fixture.nativeElement.querySelector('#tr_send_any') as HTMLButtonElement).click();
		await settle(fixture);
		expect(instance.start).toHaveBeenCalledWith({ view: stock, item: null, mode: 'send' });
		expect(router.navigate).toHaveBeenCalledWith(['/transfers', 'tr9']);
		// Closed without sending: nothing opens.
		const closed = mount(StockByLocationPage, gateway);
		await settle(closed.fixture);
		await closed.page.request(null, 'send');
		expect(closed.router.navigate).not.toHaveBeenCalled();
	});

	it('sends from the person’s own location, telling the challan, CGST + SGST and IGST paths apart', async () => {
		const send = vi.fn(() => of({ id: 'tr9' }));
		const { fixture, page } = mount(RequestPopup, { send, request: vi.fn() });
		const modal = TestBed.inject(NgbActiveModal) as unknown as { close: ReturnType<typeof vi.fn> };
		page.start({ view: stock as never, item: null, mode: 'send' });
		fixture.detectChanges();
		expect([page.mode(), page.from(), page.to(), page.fromName(), page.freeHere()]).toEqual([
			'send',
			'loc_bar',
			'',
			'Barasat',
			2,
		]);
		expect(page.homes().map((l) => l.id)).toEqual(['loc_gar', 'loc_bar']);
		expect(page.targets().map((l) => l.id)).not.toContain('loc_bar');
		expect([page.route(), page.ready(), page.targetName()]).toEqual([null, false, '']);
		const text = () => fixture.nativeElement.textContent as string;
		expect(text()).toContain('tr_send_title');
		expect(fixture.nativeElement.querySelector('#tr_send_from')).not.toBeNull();
		expect(fixture.nativeElement.querySelector('#tr_needed_by')).toBeNull();
		const routeTo = (id: string) => {
			page.to.set(id);
			fixture.detectChanges();
			return page.route();
		};
		expect(routeTo('loc_gar')).toBe('challan');
		expect(routeTo('loc_pop')).toBe('challan');
		expect(routeTo('loc_wb2')).toBe('cgst_sgst');
		expect(routeTo('loc_od')).toBe('igst');
		expect([page.ready(), page.targetName(), text()]).toEqual([
			true,
			'Bhubaneswar',
			expect.stringContaining('tr_send_route_igst'),
		]);
		expect(routeTo('loc_od0')).toBe('receiver_unregistered');
		expect(page.ready()).toBe(false);
		expect(text()).toContain('tr_problem_transfer_receiver_unregistered');
		page.setFrom('loc_pop');
		expect([page.from(), page.to(), page.route()]).toEqual(['loc_pop', 'loc_od0', 'sender_unregistered']);
		page.setFrom('loc_od0');
		expect(page.to()).toBe('');
		page.setFrom('loc_bar');
		page.to.set('loc_od');
		page.quantity.set(2);
		page.neededBy.set('2026-12-01');
		page.note.set(' Puja window ');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_send') as HTMLButtonElement).click();
		await settle(fixture);
		expect(send).toHaveBeenCalledWith({
			fromLocationId: 'loc_bar',
			toLocationId: 'loc_od',
			lines: [{ variantId: 'v_kan', quantity: 2 }],
			neededBy: null,
			forOrderId: null,
			note: 'Puja window',
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'tr9' });
		expect(page.rupees(50_000)).toBe('₹50,000');
		expect(page.rupees(null)).toBe('—');
	});

	it('sends from the first place worked at when the chip is elsewhere, and from nowhere with none', () => {
		const away = mount(RequestPopup, { send: vi.fn() });
		away.page.start({ view: { ...stock, here: 'loc_od' } as never, item: null, mode: 'send' });
		away.fixture.detectChanges();
		expect(away.page.from()).toBe('loc_gar');
		const lone = mount(RequestPopup, { send: vi.fn() });
		lone.page.start({ view: { ...stock, here: null, reach: ['loc_bar'] } as never, item: null, mode: 'send' });
		lone.fixture.detectChanges();
		expect([lone.page.from(), lone.fixture.nativeElement.querySelector('#tr_send_from')]).toEqual([
			'loc_bar',
			null,
		]);
		const none = mount(RequestPopup, { send: vi.fn() });
		none.page.start({ view: { ...stock, here: null, reach: [] } as never, item: null, mode: 'send' });
		expect([none.page.from(), none.page.fromName(), none.page.freeHere(), none.page.route()]).toEqual([
			'',
			'',
			0,
			null,
		]);
		const blank = mount(RequestPopup, { send: vi.fn() });
		expect([blank.page.homes(), blank.page.targets(), blank.page.route()]).toEqual([[], [], null]);
	});
});

describe('a transfer’s page (N4–N6)', () => {
	const gatewayFor = (t: Record<string, unknown>, patch: Record<string, unknown> = {}) => ({
		one: vi.fn(() => of(t)),
		decide: vi.fn(() => of({})),
		cancel: vi.fn(() => of({})),
		pack: vi.fn(() => of({})),
		receive: vi.fn(() => of({})),
		print: vi.fn(() => of(new Blob(['%PDF']))),
		...patch,
	});

	it('packs by tick or scan, needs the seal and the e-way bill above the threshold, then dispatches', async () => {
		const t = view();
		const gateway = gatewayFor(t);
		const { fixture, page, modals, instance, notifier } = mount(TransferPage, gateway, {
			id: 'tr1',
			answers: [
				[{ assetId: 'ast_0' }, { assetId: 'ast_1', name: 'box.jpg' }],
				[{ assetId: 'ast_1' }, { assetId: 'ast_2' }],
				undefined,
			],
		});
		await settle(fixture);
		expect(page.canDispatch()).toBe(false);
		page.scanCode.set('a');
		page.scan(t as never);
		page.scanCode.set('A');
		page.scan(t as never);
		page.scanCode.set('A');
		page.scan(t as never);
		page.scanCode.set('M');
		page.scan(t as never);
		page.scanCode.set('nope');
		page.scan(t as never);
		expect(page.problem()).toEqual({ key: 'counter_problem_counter_code_unknown', params: {} });
		page.setPacked('m', 'x' as never, 20);
		page.setPacked('m', 50, 20);
		expect([page.packedOf(t.lines[0] as never), page.packedOf(t.lines[1] as never)]).toEqual([2, 20]);
		page.sealEdit.set('S-55120');
		fixture.detectChanges();
		expect(page.checks().map((c) => c.ok)).toEqual([true, true, true]);
		await page.addPhoto();
		await page.addPhoto();
		await page.addPhoto();
		expect(instance.start).toHaveBeenCalledWith(expect.objectContaining({ title: 'tr_photo', accept: 'image' }));
		expect(page.photos().map((p) => p.assetId)).toEqual(['ast_0', 'ast_1', 'ast_2']);
		expect(modals.open).toHaveBeenCalledTimes(3);
		page.vehicleEdit.set(' WB 02 AB 1234 ');
		page.boxesEdit.set(2);
		page.ewayEdit.set('');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_dispatch') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.pack).toHaveBeenCalledWith('tr1', {
			lines: [
				{ lineId: 'a', packed: 2 },
				{ lineId: 'm', packed: 20 },
			],
			sealNumber: 'S-55120',
			boxes: 2,
			photoAssetIds: ['ast_0', 'ast_0', 'ast_1', 'ast_2'],
			vehicle: 'WB 02 AB 1234',
			ewayBillNumber: '',
			ewayBillMadeAt: null,
			ewayBillValidUntil: null,
			ewayBillPdfId: null,
			version: 1,
			dispatch: true,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('tr_done_dispatched');
		await page.pack(t as never, false);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_done_saved');
		expect([page.boxesOf(view() as never), page.sealOf(view({ sealNumber: 'S-9' }) as never)]).toEqual([
			2,
			'S-55120',
		]);
		page.boxesEdit.set(undefined);
		page.sealEdit.set(null);
		page.ewayEdit.set(null);
		page.vehicleEdit.set(null);
		expect([
			page.boxesOf(view({ boxes: 3 }) as never),
			page.sealOf(view({ sealNumber: 'S-9' }) as never),
			page.ewayOf(view({ ewayBillNumber: '1' }) as never),
			page.vehicleOf(view({ vehicle: 'V' }) as never),
		]).toEqual([3, 'S-9', '1', 'V']);
		const big = gatewayFor(view({ estimatedValueINR: 60_000, ewayBillNeeded: true, ewayBillNumber: null }));
		const heavy = mount(TransferPage, big, { id: 'tr1' });
		await settle(heavy.fixture);
		heavy.page.sealEdit.set('S-1');
		heavy.page.setPacked('a', 2, 2);
		heavy.page.setPacked('m', 20, 20);
		expect(heavy.page.checks()[2]).toMatchObject({ key: 'tr_check_eway', ok: false });
		heavy.page.ewayEdit.set('341012345678');
		// EW6B: the number alone is not enough; the portal's two dates come with it.
		expect(heavy.page.canDispatch()).toBe(false);
		heavy.page.madeEdit.set('2026-11-21T10:00');
		heavy.page.validEdit.set('2099-12-31T23:59');
		expect(heavy.page.canDispatch()).toBe(true);
	});

	it('takes the e-way bill’s two dates and the portal’s PDF beside the number, and words each date problem (EW6B)', async () => {
		const t = view({
			estimatedValueINR: 60_000,
			ewayBillNeeded: true,
			sealNumber: 'S-1',
			lines: [line('a', { packed: 2 })],
		});
		const gateway = gatewayFor(t);
		const { fixture, page, instance } = mount(TransferPage, gateway, {
			id: 'tr1',
			answers: [[{ assetId: 'ast_pdf', name: 'ewb.pdf' }], undefined],
		});
		await settle(fixture);
		const el = <E extends HTMLElement>(selector: string) =>
			fixture.nativeElement.querySelector(selector) as E | null;
		const type = (selector: string, value: string) => {
			const input = el<HTMLInputElement>(selector) as HTMLInputElement;
			input.value = value;
			input.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		};
		const pick = async (made: string, valid: string) => {
			pickDay(el('#tr_eway_made'), made);
			pickDay(el('#tr_eway_valid'), valid);
			await settle(fixture);
		};
		const can = () => [
			page.canDispatch(),
			!(el<HTMLButtonElement>('#tr_dispatch') as HTMLButtonElement).disabled,
			!(el<HTMLButtonElement>('#tr_save') as HTMLButtonElement).disabled,
		];
		const eway = () => page.checks()[2];
		type('#tr_eway', '14102345679012');
		expect(eway()).toMatchObject({ key: 'tr_check_eway', ok: false });
		// Made 1 Dec, 4:10 pm and valid until 2 Dec, 11:59 pm, India time; it is 4:30 pm.
		await pick('2026-12-01T16:10', '2026-12-02T23:59');
		expect([eway(), can()]).toEqual([
			{ key: 'tr_check_eway', ok: true, params: { from: '₹50,000', until: '2 Dec, 11:59 pm' } },
			[true, true, true],
		]);
		// Ended at noon: packing may stop there and be saved, but the goods can't leave.
		await pick('2026-12-01T10:00', '2026-12-01T12:00');
		expect(eway()).toMatchObject({ key: 'tr_check_eway_ended', ok: false, params: { until: '1 Dec, 12:00 pm' } });
		expect(can()).toEqual([false, false, true]);
		// Made half an hour from now, or its end not after its making: neither is saved, and the box says why.
		for (const [made, valid] of [
			['2026-12-01T17:00', '2026-12-02T23:59'],
			['2026-12-01T16:10', '2026-12-01T16:10'],
		] as const) {
			await pick(made, valid);
			expect(eway()).toMatchObject({ key: 'tr_check_eway_dates_wrong', ok: false });
			expect(can()).toEqual([false, false, false]);
		}
		// The portal's PDF: picked from the file manager, shown by name, taken off again; a closed picker adds nothing.
		expect(el('#tr_eway_pdf_file')).toBeNull();
		(el<HTMLAnchorElement>('#tr_eway_pdf') as HTMLAnchorElement).click();
		await settle(fixture);
		expect(instance.start).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'ewb_pdf_file', accept: 'any', max: 1 }),
		);
		expect(el('#tr_eway_pdf_file')?.textContent).toContain('ewb.pdf');
		await pick('2026-12-01T16:10', '2026-12-02T23:59');
		(el<HTMLButtonElement>('#tr_dispatch') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.pack).toHaveBeenLastCalledWith(
			'tr1',
			expect.objectContaining({
				ewayBillNumber: '14102345679012',
				ewayBillMadeAt: '2026-12-01T10:40:00.000Z',
				ewayBillValidUntil: '2026-12-02T18:29:00.000Z',
				ewayBillPdfId: 'ast_pdf',
			}),
		);
		(el<HTMLAnchorElement>('#tr_eway_pdf_remove') as HTMLAnchorElement).click();
		fixture.detectChanges();
		expect([page.pdfOf(t as never), el('#tr_eway_pdf_file')]).toEqual([null, null]);
		await page.attachPdf();
		expect(page.pdfOf(t as never)).toBeNull();
		// Up to the limit: not needed with no number, but a number typed anyway needs its dates.
		page.ewayEdit.set('');
		const small = view({ ewayBillNumber: null });
		expect(page.checks()[2]).toMatchObject({ key: 'tr_check_eway', ok: false });
		const under = mount(TransferPage, gatewayFor(small), { id: 'tr1' });
		await settle(under.fixture);
		expect(under.page.checks()[2]).toMatchObject({ key: 'tr_check_eway_not_needed', ok: true });
		under.page.ewayEdit.set('14102345679012');
		expect(under.page.checks()[2]).toMatchObject({ key: 'tr_check_eway', ok: false });
		// The page takes the API's answer and compares nothing itself: its cost is under the limit, its invoice above it.
		const taxed = mount(TransferPage, gatewayFor(view({ ewayValueINR: 51_000, ewayBillNeeded: true })), {
			id: 'tr1',
		});
		await settle(taxed.fixture);
		expect(taxed.page.checks()[2]).toMatchObject({ key: 'tr_check_eway', ok: false });
		// No Rule 138 limit in force (RS-GST): no e-way bill is needed at any value.
		const noLimit = mount(TransferPage, gatewayFor(view({ ewayValueINR: 51_000, ewayBillFromINR: null })), {
			id: 'tr1',
		});
		await settle(noLimit.fixture);
		expect(noLimit.page.checks()[2]).toMatchObject({ key: 'tr_check_eway_not_needed', ok: true });
		// What was saved shows again: the dates in India time, the PDF named for what it is.
		const saved = view({
			ewayBillNumber: '14102345679012',
			ewayBillMadeAt: '2026-12-01T10:40:00.000Z',
			ewayBillValidUntil: '2026-12-02T18:29:00.000Z',
			ewayBillPdfId: 'ast_saved',
		});
		const again = mount(TransferPage, gatewayFor(saved), { id: 'tr1' });
		await settle(again.fixture);
		expect([
			again.page.madeOf(saved as never),
			again.page.validOf(saved as never),
			again.page.pdfOf(saved as never),
		]).toEqual(['2026-12-01T16:10', '2026-12-02T23:59', { assetId: 'ast_saved', name: null }]);
		expect((again.fixture.nativeElement.querySelector('#tr_eway_pdf_file') as HTMLElement).textContent).toContain(
			'ewb_pdf_file',
		);
	});

	it('takes a new e-way bill for goods on their way with none, in a pop-up with the packing fields (EW6C)', async () => {
		const t = view({
			status: 'in_transit',
			vehicle: 'WB 26 C 7781',
			valueINR: 54_000,
			branchInvoice: {
				number: 'TI/26-27/000003',
				date: '2026-12-01',
				fromGstin: '19AAAPT4321K1ZK',
				toGstin: '21AAAPT4321K1ZZ',
				taxableINR: 54_000,
				igstINR: 2_700,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 56_700,
				ratePercent: 5,
			},
			may: { decide: false, pack: false, receive: false, cancel: false, ewayBill: true },
			ewayBillNeeded: true,
			asOf: '2026-12-01T14:00:00.000Z',
		});
		const refusal = { error: { message: 'transfer_eway_bill:eway_bill_ended' } };
		const eWayBill = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal))
			.mockReturnValue(of({}));
		const gateway = gatewayFor(t, { eWayBill });
		const { fixture, page, modals, instance, notifier } = mount(TransferPage, gateway, {
			id: 'tr1',
			// The pop-up itself, then the file manager twice (a file, then closed), then the pop-up opened and closed again.
			answers: [true, [{ assetId: 'ast_pdf', name: 'ewb.pdf' }], undefined, true],
		});
		await settle(fixture);
		const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;
		// Above the limit with its tax: the warning and the button; the line says it's needed.
		expect([!!el('#tr_ewb_needed'), !!el('#tr_ewb_enter')]).toEqual([true, true]);
		expect(fixture.nativeElement.textContent).toContain('tr_eway_from');
		(el('#tr_ewb_enter') as HTMLButtonElement).click();
		expect(modals.open).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ windowClass: 'theme-modal' }),
		);
		expect([page.entryFor()?.id, page.entry()]).toEqual([
			'tr1',
			{ number: '', made: '', valid: '', vehicle: 'WB 26 C 7781' },
		]);
		expect(page.entryCheck()).toMatchObject({ key: 'tr_check_eway_entry', ok: false });
		page.setEntry('number', '14102345679120');
		page.setEntry('made', '2026-12-01T19:00');
		expect(page.entryCheck()).toMatchObject({ key: 'tr_check_eway_entry', ok: false });
		page.setEntry('valid', '2026-12-01T19:10');
		expect(page.entryCheck()).toMatchObject({ key: 'tr_check_eway_ended', params: { until: '1 Dec, 7:10 pm' } });
		page.setEntry('valid', '2026-12-02T23:59');
		page.setEntry('vehicle', ' WB 02 AK 4410 ');
		expect(page.entryCheck()).toMatchObject({ key: 'tr_check_eway_entry', ok: true });
		await page.attachEntryPdf();
		expect(instance.start).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'ewb_pdf_file', max: 1 }));
		expect(page.entryPdf()).toEqual({ assetId: 'ast_pdf', name: 'ewb.pdf' });
		await page.attachEntryPdf();
		expect(page.entryPdf()).toEqual({ assetId: 'ast_pdf', name: 'ewb.pdf' });
		// A refusal stays in the pop-up, in the check's words with the date typed.
		await page.saveEntry(t as never);
		expect(page.entryProblem()).toEqual({ key: 'tr_check_eway_ended', params: { until: '2 Dec, 11:59 pm' } });
		await page.saveEntry(t as never);
		expect(eWayBill).toHaveBeenLastCalledWith('tr1', {
			ewayBillNumber: '14102345679120',
			ewayBillMadeAt: '2026-12-01T13:30:00.000Z',
			ewayBillValidUntil: '2026-12-02T18:29:00.000Z',
			ewayBillPdfId: 'ast_pdf',
			vehicle: 'WB 02 AK 4410',
			version: 1,
		});
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_ewb_entered');
		page.entryPdf.set(null);
		await page.saveEntry(t as never);
		expect(eWayBill).toHaveBeenLastCalledWith('tr1', expect.objectContaining({ ewayBillPdfId: null }));
		expect([page.entryProblem(), page.entryBusy()]).toEqual([null, false]);
		page.openEntry(t as never, null as never);
		page.closeEntry();
		expect(page.entryPdf()).toBeNull();
		// Up to the limit: the button on its own, and the line says it isn't needed.
		const small = mount(TransferPage, gatewayFor({ ...t, ewayBillNeeded: false }), { id: 'tr1' });
		await settle(small.fixture);
		const at = (selector: string) => small.fixture.nativeElement.querySelector(selector) as HTMLElement | null;
		expect([!!at('#tr_ewb_needed'), !!at('#tr_ewb_enter')]).toEqual([false, true]);
		expect(small.fixture.nativeElement.textContent).toContain('tr_eway_not_needed');
		// With no transfer chosen there is nothing to have ended.
		small.page.setEntry('number', '14102345679120');
		small.page.setEntry('made', '2026-12-01T10:00');
		small.page.setEntry('valid', '2026-12-01T12:00');
		expect(small.page.entryCheck()).toMatchObject({ key: 'tr_check_eway_entry', ok: true });
	});

	it('approves, rejects or cancels with a reason, and keeps a refusal in words', async () => {
		const asked = view({ status: 'requested', may: { decide: true, pack: false, receive: false, cancel: true } });
		const gateway = gatewayFor(asked, {
			cancel: vi.fn(() => throwError(() => ({ error: { message: 'transfer_already_left' } }))),
		});
		const { fixture, page } = mount(TransferPage, gateway, { id: 'tr1' });
		await settle(fixture);
		(fixture.nativeElement.querySelector('#tr_approve') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.decide).toHaveBeenCalledWith('tr1', { approve: true, reason: '', version: 1 });
		(fixture.nativeElement.querySelector('#tr_reject') as HTMLButtonElement).click();
		fixture.detectChanges();
		page.reason.set(' Needed here ');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_confirm_reason') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.decide).toHaveBeenLastCalledWith('tr1', { approve: false, reason: 'Needed here', version: 1 });
		expect(page.asking()).toBeNull();
		(fixture.nativeElement.querySelector('#tr_cancel') as HTMLButtonElement).click();
		fixture.detectChanges();
		page.reason.set('Order cancelled');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_confirm_reason') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_already_left', params: {} });
		expect(page.asking()).toBe('cancel');
	});

	it('counts what arrived, needs a reason for short and damaged pieces, and receives', async () => {
		const moving = view({
			status: 'in_transit',
			challanNumber: 'DC/26-27/000031',
			valueINR: 46_200,
			may: { decide: false, pack: false, receive: true, cancel: false },
			lines: [line('a', { packed: 2 }), line('b', { packed: 2 })],
		});
		const gateway = gatewayFor(moving);
		const { fixture, page } = mount(TransferPage, gateway, { id: 'tr1' });
		await settle(fixture);
		const [a, b] = moving.lines as never[];
		expect([page.shortPieces(), page.damagedPieces()]).toEqual([0, 0]);
		page.setCount(a, 'arrived', 1);
		page.setCount(a, 'damaged', 5);
		page.setCount(b, 'damaged', 2);
		page.setCount(b, 'arrived', 1);
		page.setCount(b, 'arrived', 'x' as never);
		page.setNote(a, 'one stained');
		page.short.set('transit_loss');
		fixture.detectChanges();
		expect([page.shortPieces(), page.damagedPieces()]).toEqual([3, 1]);
		expect(fixture.nativeElement.textContent).toContain('tr_receive_warning');
		(fixture.nativeElement.querySelector('#tr_receive') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.receive).toHaveBeenCalledWith('tr1', {
			lines: [
				{ lineId: 'a', arrived: 1, damaged: 1, note: 'one stained' },
				{ lineId: 'b', arrived: 0, damaged: 0, note: '' },
			],
			short: 'transit_loss',
			version: 1,
		});
		(fixture.nativeElement.querySelector('#tr_print') as HTMLButtonElement).click();
		await settle(fixture);
		expect(opened).toHaveLength(1);
	});

	it('shows a finished transfer’s steps, values and documents, and says when the print fails', async () => {
		const done = view({
			status: 'rejected',
			rejectReason: 'Needed here',
			crossGstin: true,
			branchInvoice: {
				number: 'TI/26-27/000300',
				date: '2026-11-21',
				fromGstin: '19DBYPS6736R1ZZ',
				toGstin: '19DBYPS6736R2ZY',
				taxableINR: 8_200,
				igstINR: 0,
				cgstINR: 205,
				sgstINR: 205,
				totalINR: 8_610,
				ratePercent: 5,
			},
			sealNumber: 'S-1',
			may: { decide: false, pack: false, receive: false, cancel: false },
			lines: [line('a', { arrived: 2, valueINR: 8_200 }), line('b')],
		});
		const gateway = gatewayFor(done, {
			print: vi.fn(() => throwError(() => ({ error: { message: 'transfer_not_dispatched' } }))),
		});
		const { fixture, page } = mount(TransferPage, gateway, { id: 'tr1' });
		await settle(fixture);
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('Needed here');
		expect(text).toContain('TI/26-27/000300');
		expect(text).toContain('₹8,200');
		expect(text).toContain('tr_cgst');
		expect(page.taxHeads(done['branchInvoice'] as never).map((h) => h.rate)).toEqual([' 2.5%', ' 2.5%']);
		expect(page.stepAt(done as never, 'requested')).toBe('21 Nov 2026');
		expect(page.stepAt(done as never, 'received')).toBeNull();
		// Received short is still received: its step shows the day.
		const short = {
			timeline: [{ status: 'received_short', at: '2026-11-06T05:00:00.000Z', by: null, byName: null }],
		};
		expect(page.stepAt(short as never, 'received')).toBe('6 Nov 2026');
		expect(page.stepAt(short as never, 'in_transit')).toBeNull();
		expect([page.text(null, 'piece'), page.date(null)]).toEqual(['—', '—']);
		await page.print(done as never);
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_not_dispatched', params: {} });
		// Revision 6, C1: a sent transfer's first step, a branch invoice's tax rows and what was lost on the way.
		const sent = view({
			status: 'received_short',
			startedBy: 'sender',
			crossGstin: true,
			short: 'transit_loss',
			shortValueINR: 1_000,
			lostInputTax: { cgstINR: 25, sgstINR: 25 },
			branchInvoice: {
				number: 'TI/26-27/000014',
				date: '2026-11-29',
				fromGstin: '19DBYPS6736R1ZZ',
				toGstin: '21DBYPS6736R1ZX',
				taxableINR: 60_000,
				igstINR: 3_000,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 63_000,
				ratePercent: 5,
			},
			lines: [
				line('a', { arrived: 1, title: 'Tant saree' }),
				line('m', { soldBy: 'metre', quantity: 20, arrived: 20 }),
			],
			may: { decide: false, pack: false, receive: false, cancel: false },
		});
		const shown = mount(TransferPage, gatewayFor(sent), { id: 'tr1' });
		await settle(shown.fixture);
		const rows = shown.fixture.nativeElement.textContent as string;
		for (const word of [
			'tr_step_sent',
			'tr_page_sub_sent',
			'tr_igst',
			'₹63,000',
			'tr_lost_on_way',
			'tr_lost_input_tax',
			'₹50',
		])
			expect(rows).toContain(word);
		expect(shown.page.stepKey(sent as never, 'packing')).toBe('tr_step_packing');
		expect(shown.page.taxHeads(sent['branchInvoice'] as never)).toEqual([
			{ key: 'tr_igst', amount: 3_000, rate: ' 5%' },
		]);
		expect(
			shown.page.taxHeads({
				...(sent['branchInvoice'] as object),
				toGstin: '19DBYPS6736R2ZY',
				ratePercent: null,
			} as never),
		).toEqual([
			{ key: 'tr_cgst', amount: 0, rate: '' },
			{ key: 'tr_sgst', amount: 0, rate: '' },
		]);
		expect(shown.page.lostText(sent as never)).toBe('1 Tant saree');
		expect(page.stepKey(done as never, 'requested')).toBe('tr_step_requested');
		const nothing = mount(TransferPage, gatewayFor(done));
		expect([
			nothing.page.checks(),
			nothing.page.shortPieces(),
			nothing.page.damagedPieces(),
			nothing.page.canDispatch(),
		]).toEqual([[], 0, 0, false]);
	});
});

describe('the transfers gateway, words and routes', () => {
	it('calls each transfer route', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(TransfersGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/transfers`;
		const calls: [() => unknown, string, string][] = [
			[() => gateway.stock({ chip: 'low' }), 'GET', '/stock?chip=low'],
			[() => gateway.list({ chip: 'all' }), 'GET', '?chip=all'],
			[() => gateway.one('tr/1'), 'GET', '/tr%2F1'],
			[() => gateway.request({} as never), 'POST', ''],
			[() => gateway.send({} as never), 'POST', '/send'],
			[() => gateway.decide('t', {} as never), 'POST', '/t/decide'],
			[() => gateway.pack('t', {} as never), 'POST', '/t/pack'],
			[() => gateway.eWayBill('t', {} as never), 'POST', '/t/e-way-bill'],
			[() => gateway.receive('t', {} as never), 'POST', '/t/receive'],
			[() => gateway.cancel('t', {} as never), 'POST', '/t/cancel'],
			[() => gateway.print('t'), 'GET', '/t/print'],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			http.expectOne((req) => req.method === method && req.urlWithParams === api + path).flush(
				path.endsWith('print') ? new Blob() : {},
			);
		}
		http.verify();
	});

	it('words each refusal, naming the SKU or what keeps Dispatch off', () => {
		expect(transferProblemKey('transfer_same_location')).toEqual({
			key: 'tr_problem_transfer_same_location',
			params: {},
		});
		for (const code of ['transfer_sender_unregistered', 'transfer_receiver_unregistered'])
			expect(transferProblemKey(code)).toEqual({ key: `tr_problem_${code}`, params: {} });
		expect(transferProblemKey('location_out_of_scope')).toEqual({
			key: 'cash_problem_location_out_of_scope',
			params: {},
		});
		expect(transferProblemKey('transfer_cannot_dispatch:seal_missing')).toEqual({
			key: 'tr_problem_cannot_dispatch',
			params: { what: 'seal_missing' },
		});
		for (const code of [
			'transfer_not_enough_stock',
			'cost_layers_missing',
			'transfer_hsn_missing',
			'transfer_hsn_rate_missing',
			'transfer_count_missing',
			'transfer_count_wrong',
		])
			expect(transferProblemKey(`${code}:KAN`)).toEqual({ key: `tr_problem_${code}`, params: { sku: 'KAN' } });
		expect(transferProblemKey('voucher_problem:role_not_mapped:transit_loss')).toEqual({
			key: 'cash_problem_role',
			params: { role: 'transit_loss' },
		});
		expect(transferProblemKey('voucher_problem:period_locked').key).toBe('accounts_problem_period_locked');
		// No answer at all, or one that sent no refusal.
		expect(transferProblemKey('cash_failed').key).toBe('something_went_wrong_please_try_again');
		expect(transferProblemKey('boom')).toEqual({ key: 'cash_failed', params: { code: 'boom' } });
		// EW6C: a new bill's refusals, in the packing check's words.
		expect([
			transferProblemKey('transfer_eway_bill_active').key,
			transferProblemKey('transfer_eway_bill:eway_bill_ended').key,
		]).toEqual(['tr_problem_transfer_eway_bill_active', 'tr_check_eway_ended']);
	});

	it('keeps the chips equal to the contract’s, words quantities, and lazy-loads every page', async () => {
		expect([...TRANSFER_CHIPS]).toEqual([...CONTRACT_CHIPS]);
		const inWords = (lang: 'en' | 'bn') => {
			const t = (key: string, params: object) =>
				String(shippedWords(lang, /^unit_metres$/)[key]).replace(
					'{{value}}',
					(params as { value: string }).value,
				);
			return [quantityText(25, 'metre', t), quantityText(123_450, 'metre', t), quantityText(3, 'piece', t)];
		};
		expect(inWords('en')).toEqual(['2.5 m', '12,345 m', '3']);
		expect(inWords('bn')).toEqual(['2.5 মি.', '12,345 মি.', '3']);
		const pages = await Promise.all(transferRoutes.map((route) => route.loadComponent()));
		expect(pages).toHaveLength(3);
	});
});
