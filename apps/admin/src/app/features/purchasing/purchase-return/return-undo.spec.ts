import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { PURCHASE_REFUSALS } from '@core/purchasing/purchase-refusals.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { ReturnUndoPopup } from './return-undo-popup';
import { ReturnView, returnStep } from './return-view';

import type { PurchasePlace } from '@saha-textile/contracts';

/** B7-ED5 (brief "Refunds, fees and draft entries", round 7): Cancel this return, as drawn. */

const places = vi.hoisted(() => ({ list: [] as PurchasePlace[] }));
vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	const { signal: make } = await import('@angular/core');
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(make(places.list), make(null)) };
});
const viewDoc = signal<unknown>(undefined);
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[]; queryFn: () => Promise<unknown> }) => {
		const read = options();
		void read.queryFn().catch(() => null);
		// The header pill's answer: the reader works at the warehouse the return left from.
		const pill = () => ({ choices: [{ id: 'loc_kol', name: 'Kolkata warehouse', shortCode: 'KOL' }] });
		const data = read.queryKey.includes('one') ? viewDoc : read.queryKey.includes('chip') ? pill : () => [];
		return { data, isError: () => false };
	},
}));

const place = (id: string, name: string) => ({ id, name, shortCode: id, gstin: null, isDefault: false }) as never;
places.list = [place('loc_kol', 'Kolkata warehouse'), place('loc_salt', 'Salt Lake store')];

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount<T>(component: Type<T>, gateway: Record<string, unknown>, answers: unknown[] = []) {
	const queue = [...answers];
	const instance = { start: vi.fn(async () => undefined) };
	const modals = {
		open: vi.fn(() => {
			const answer = queue.shift();
			return {
				componentInstance: instance,
				result: answer === undefined ? Promise.reject(new Error('closed')) : Promise.resolve(answer),
			};
		}),
	};
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const toasts = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: { pr_problem_purchase_return_undo_settled: SETTLED } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: active },
			{ provide: NotificationService, useValue: toasts },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['purchase_return.send']), isSuperAdmin: () => false },
			},
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'pr_1' }) } } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, modals, instance, active, toasts };
}

const SETTLED = PURCHASE_REFUSALS.en['pr_problem_purchase_return_undo_settled'] as string;

const line = (o: Record<string, unknown> = {}) => ({
	lineId: 'prl_1',
	entryLineId: 'pel_1',
	productId: 'p_seq',
	variantId: 'v_seq',
	sku: 'ST-SEQ-3141-3141-base',
	title: 'Antique Gold Gota Patti Sequin Saree',
	optionsLabel: 'single',
	soldBy: 'piece',
	imageUrl: null,
	quantity: 2,
	unitCostINR: 900,
	gstRatePct: 5,
	taxableINR: 1_800,
	taxINR: 90,
	totalINR: 1_890,
	...o,
});
/** DN/26-27/000001 as drawn. */
const doc = (o: Record<string, unknown> = {}) => ({
	id: 'pr_1',
	number: 'DN/26-27/000001',
	kind: 'return_goods',
	status: 'sent',
	origin: 'manual',
	purchaseEntryId: 'pe_9',
	purchaseEntryNumber: 'PE/25-26/000009',
	supplierId: 'sup_surat',
	supplierName: 'Surat Silk Mills LLP',
	locationId: 'loc_kol',
	taxType: 'inter_state',
	reason: 'quality_after_accepting',
	noteToSupplier: 'Weave pulls on two pieces found after accepting.',
	photoAssetIds: [],
	lines: [line()],
	taxableINR: 1_800,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 90,
	totalINR: 1_890,
	challanNumber: 'DC/26-27/000001',
	courier: 'DTDC',
	docket: 'D7712450981',
	sentAt: '2026-12-22T00:04:00.000Z',
	sentBy: 'adm_owner',
	settlements: [],
	settledINR: 0,
	settledAt: null,
	settledBy: null,
	cancellation: null,
	holdId: null,
	createdBy: 'adm_owner',
	createdAt: '2026-12-22T00:04:00.000Z',
	updatedAt: '2026-12-22T00:04:00.000Z',
	updatedBy: 'adm_owner',
	version: 4,
	...o,
});
const checks = (o: Record<string, unknown> = {}) => ({
	on: '2026-12-22',
	sentOn: '2026-12-22',
	settled: false,
	booksOpen: true,
	layerFound: true,
	entry: 'JV/26-27/000236',
	itcClaimable: true,
	allowed: true,
	...o,
});

/** The clock of the picture, or another day's: what the books date the undo is the day it is done. */
const today = (moment = '2026-12-22T06:30:00.000Z') => vi.useFakeTimers({ now: new Date(moment), toFake: ['Date'] });
afterEach(() => vi.useRealTimers());

describe('Cancel this return (B7-ED5)', () => {
	it('checks it for the day, says what it changes as drawn, and cancels with the reason', async () => {
		today();
		const gateway = {
			returnUndoChecks: vi.fn(() => of(checks())),
			undoReturn: vi.fn(() => of(doc({ status: 'cancelled' }))),
		};
		const { fixture, page, active } = mount(ReturnUndoPopup, gateway);
		await page.start(doc() as never);
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'pr_undo_title',
			'pr_undo_info',
			'pr_undo_check_settled',
			'tr_undo_check_books',
			'tr_undo_never_left',
			'pr_status_came_back',
			'cn_why_logged',
			'pr_undo_stock',
			'pr_undo_books',
			'pr_undo_tax_title',
			'pr_undo_supplier',
			'pr_undo_dn_cancelled',
			'tr_undo_timeline_cancelled',
			'pr_undo_keep',
			'pr_undo_cancel',
		])
			expect(text).toContain(word);
		expect(text).not.toContain('pr_undo_check_layer');
		expect([page.sentWith(), page.pieces(), page.placeName()]).toEqual([
			'challan_no, DTDC D7712450981',
			2,
			'Kolkata warehouse',
		]);
		expect(page.bookLines()).toBe('Stock in hand Dr ₹1,800.00 · Input IGST Dr ₹90.00 · Suppliers Cr ₹1,890.00');
		expect(page.taxBack()).toBe('₹90 IGST');
		expect(page.monthShown()).toBe('December 2026');
		const confirm = () => fixture.nativeElement.querySelector('#pr_undo_confirm') as HTMLButtonElement;
		expect(confirm().disabled).toBe(true);
		page.reason.set('The pickup never came; both pieces are still on our shelf.');
		fixture.detectChanges();
		confirm().click();
		await settle(fixture);
		expect(gateway.undoReturn).toHaveBeenCalledWith('pr_1', {
			how: 'never_left',
			on: null,
			locationId: null,
			courier: '',
			reason: 'The pickup never came; both pieces are still on our shelf.',
			version: 4,
		});
		expect(active.close).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
	});

	it('goes into the year India is in, also while a computer elsewhere is still in the old one', async () => {
		const gateway = { returnUndoChecks: vi.fn(() => of(checks())), undoReturn: vi.fn() };
		for (const [moment, on, month] of [
			['2026-12-31T18:29:59.000Z', '2026-12-31', 'December 2026'],
			['2026-12-31T18:30:00.000Z', '2027-01-01', 'January 2027'],
		] as const) {
			today(moment);
			const { page } = mount(ReturnUndoPopup, gateway);
			await page.start(doc() as never);
			expect([page.day(), page.monthShown()]).toEqual([on, month]);
		}
	});

	it('"Goods sent back by the supplier" asks the day on the theme’s picker, where and how they came', async () => {
		const gateway = {
			returnUndoChecks: vi.fn(() => of(checks({ on: '2026-12-22' }))),
			undoReturn: vi.fn(() => of(doc({ status: 'cancelled' }))),
		};
		const { fixture, page } = mount(ReturnUndoPopup, gateway);
		await page.start(doc() as never);
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#pr_undo_came_back') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await settle(fixture);
		expect(page.how()).toBe('came_back');
		expect(fixture.nativeElement.querySelector('app-period-picker#pr_undo_on')).not.toBeNull();
		await page.pickDay({ from: '2026-12-22', to: '2026-12-22' } as never);
		await page.pickDay({ from: null } as never);
		page.arrivedAt.set('loc_salt');
		page.courier.set(' DTDC D7712459034 ');
		page.reason.set('The supplier refused the return.');
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'pr_undo_arrived_on',
			'pr_undo_arrived_at',
			'pr_undo_courier',
			'pr_undo_stock_on',
			'pr_undo_dn_came_back',
			'pr_undo_log_came_back',
			'pr_undo_came_back_confirm',
		])
			expect(text).toContain(word);
		expect(page.placeName()).toBe('Salt Lake store');
		await page.confirm();
		expect(gateway.undoReturn).toHaveBeenCalledWith('pr_1', {
			how: 'came_back',
			on: '2026-12-22',
			locationId: 'loc_salt',
			courier: 'DTDC D7712459034',
			reason: 'The supplier refused the return.',
			version: 4,
		});
		page.arrivedAt.set(null);
		expect(page.ready()).toBe(false);
		(fixture.nativeElement.querySelector('#pr_undo_never_left') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await settle(fixture);
		expect(page.how()).toBe('never_left');
	});

	it('shows each refusal red, keeps the confirm off, and words what the server refused', async () => {
		const gateway = {
			returnUndoChecks: vi.fn(() =>
				of(checks({ settled: true, booksOpen: false, layerFound: false, entry: null, allowed: false })),
			),
			undoReturn: vi
				.fn()
				.mockReturnValueOnce(
					throwError(() => ({
						error: {
							message: 'purchase_return_undo_settled',
							issues: [
								{
									code: 'purchase_return_undo_settled',
									message: 'x',
									path: ['purchase_return_undo_settled'],
								},
							],
						},
					})),
				)
				.mockReturnValueOnce(
					throwError(() => ({
						error: {
							message: 'stale_version',
							issues: [
								{
									code: 'stale_version',
									message: 'Changed by Rina. Reload to see it.',
									path: ['stale_version'],
								},
							],
						},
					})),
				)
				.mockReturnValueOnce(throwError(() => new Error('down'))),
		};
		const { fixture, page } = mount(ReturnUndoPopup, gateway);
		await page.start(doc({ cgstINR: 45, sgstINR: 45, igstINR: 0 }) as never);
		page.reason.set('A good reason');
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of ['cn_yes', 'cn_closed', 'pr_undo_check_layer', 'pr_undo_layer_gone', 'pr_undo_books_none'])
			expect(text).toContain(word);
		expect(fixture.nativeElement.querySelectorAll('.status-danger').length).toBe(3);
		expect(page.taxBack()).toBe('pr_undo_tax_halves');
		expect(page.bookLines()).toBe(
			'Stock in hand Dr ₹1,800.00 · Input CGST Dr ₹45.00 · Input SGST Dr ₹45.00 · Suppliers Cr ₹1,890.00',
		);
		expect((fixture.nativeElement.querySelector('#pr_undo_confirm') as HTMLButtonElement).disabled).toBe(true);
		await page.confirm();
		expect(gateway.undoReturn).not.toHaveBeenCalled();
		page.checks.set(checks() as never);
		await page.confirm();
		expect(page.problem()).toBe(SETTLED);
		await page.confirm();
		expect(page.problem()).toBe('Changed by Rina. Reload to see it.');
		await page.confirm();
		expect(page.problem()).toBe('purchasing_action_failed');
		expect(page.busy()).toBe(false);
	});

	it('words a claim, several lines, no input tax, and a book with no input credit', async () => {
		const gateway = { returnUndoChecks: vi.fn(() => of(checks({ itcClaimable: false }))), undoReturn: vi.fn() };
		const { fixture, page } = mount(ReturnUndoPopup, gateway);
		await page.start(
			doc({ kind: 'short_supply', challanNumber: null, courier: null, docket: null, locationId: null }) as never,
		);
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of ['pr_undo_info_claim', 'pr_undo_stock_none', 'pr_undo_dn_only'])
			expect(text).toContain(word);
		expect(text).not.toContain('pr_undo_tax_title');
		expect((fixture.nativeElement.querySelector('#pr_undo_came_back') as HTMLInputElement).disabled).toBe(true);
		expect(page.bookLines()).toBe('Stock in hand Dr ₹1,890.00 · Suppliers Cr ₹1,890.00');
		expect([page.taxBack(), page.sentWith(), page.placeName()]).toEqual(['', 'challan_no', '—']);
		// A claim needs no place: it moves nothing.
		page.how.set('came_back');
		page.reason.set('Sent by mistake');
		expect(page.ready()).toBe(true);
		const many = mount(ReturnUndoPopup, { returnUndoChecks: vi.fn(() => of(checks())), undoReturn: vi.fn() });
		await many.page.start(
			doc({ lines: [line(), line({ lineId: 'prl_2', soldBy: 'metre', quantity: 25 })], igstINR: 0 }) as never,
		);
		many.fixture.detectChanges();
		expect(many.fixture.nativeElement.textContent).toContain('pr_undo_stock_lines');
		expect([many.page.pieces(), many.page.taxBack(), many.page.onlyLine()]).toEqual([3, '', null]);
		const metre = mount(ReturnUndoPopup, { returnUndoChecks: vi.fn(() => of(checks())), undoReturn: vi.fn() });
		await metre.page.start(doc({ lines: [line({ soldBy: 'metre', quantity: 25, unitCostINR: 31 })] }) as never);
		metre.fixture.detectChanges();
		expect(metre.fixture.nativeElement.textContent).toContain('pr_undo_stock');
	});

	it('does nothing before it knows the return', async () => {
		const gateway = { returnUndoChecks: vi.fn(), undoReturn: vi.fn() };
		const { page } = mount(ReturnUndoPopup, gateway);
		await page.check();
		await page.confirm();
		expect([
			page.sentWith(),
			page.bookLines(),
			page.taxBack(),
			page.moved(),
			page.pieces(),
			page.onlyLine(),
		]).toEqual(['', '', '', false, 0, null]);
		expect(gateway.returnUndoChecks).not.toHaveBeenCalled();
	});
});

describe('the return page, cancelled (B7-ED5)', () => {
	const gateway = { returnDoc: vi.fn(() => of(doc())), returnActivity: vi.fn(() => of([])) };

	it('offers Cancel this return while sent and unsettled, and says which way it was undone', async () => {
		viewDoc.set(doc());
		const answers = [
			doc({ status: 'cancelled', cancellation: { how: 'never_left' } }),
			doc({ status: 'cancelled', number: null, cancellation: { how: 'came_back' } }),
		];
		const { fixture, page, modals, instance, toasts } = mount(ReturnView, gateway, answers);
		await settle(fixture);
		(fixture.nativeElement.querySelector('#pr_undo_open') as HTMLButtonElement).click();
		await settle(fixture);
		expect(modals.open).toHaveBeenCalledWith(ReturnUndoPopup, { centered: true, size: 'lg' });
		expect(instance.start).toHaveBeenCalledWith(doc());
		expect(toasts.showSuccess).toHaveBeenLastCalledWith('pr_done_cancelled');
		await page.undo();
		expect(toasts.showSuccess).toHaveBeenLastCalledWith('pr_done_came_back');
		await page.undo();
		expect(toasts.showSuccess).toHaveBeenCalledTimes(2);
		viewDoc.set(doc({ settledINR: 100 }));
		fixture.detectChanges();
		expect(fixture.nativeElement.querySelector('#pr_undo_open')).toBeNull();
		viewDoc.set(undefined);
		await page.undo();
		expect(modals.open).toHaveBeenCalledTimes(3);
	});

	it('reads Open ₹0, Cancelled, and the red line with what came back and the entry that reversed it', async () => {
		const cancellation = {
			how: 'never_left',
			on: '2026-12-22',
			locationId: 'loc_kol',
			courier: '',
			reason: 'The pickup never came; both pieces are still on our shelf.',
			at: '2026-12-22T06:10:00.000Z',
			by: 'adm_owner',
			byName: 'Owner',
			voucherId: 'jv_238',
			voucherNumber: 'JV/26-27/000238',
		};
		viewDoc.set(doc({ status: 'cancelled', cancellation }));
		const { fixture, page } = mount(ReturnView, gateway);
		await settle(fixture);
		expect([page.open(), page.step(), returnStep({ status: 'settled' })]).toEqual([0, 1, 2]);
		const text = fixture.nativeElement.textContent as string;
		for (const word of ['pr_status_cancelled', 'pr_cancelled_line', 'pr_cancelled_stock_entry'])
			expect(text).toContain(word);
		expect(fixture.nativeElement.querySelector('#pr_undo_open')).toBeNull();
		viewDoc.set(
			doc({ status: 'cancelled', cancellation: { ...cancellation, how: 'came_back', voucherNumber: null } }),
		);
		fixture.detectChanges();
		const back = fixture.nativeElement.querySelector('#pr_cancelled_line')?.textContent as string;
		expect([
			back.includes('pr_came_back_line'),
			back.includes('pr_cancelled_stock '),
			back.includes('entry'),
		]).toEqual([true, true, false]);
		viewDoc.set(doc({ status: 'cancelled', kind: 'short_supply', cancellation }));
		fixture.detectChanges();
		expect(fixture.nativeElement.querySelector('#pr_cancelled_line')?.textContent).toContain('pr_cancelled_entry');
		viewDoc.set(
			doc({ status: 'cancelled', origin: 'goods_check', cancellation: { ...cancellation, voucherNumber: null } }),
		);
		fixture.detectChanges();
		const bare = fixture.nativeElement.querySelector('#pr_cancelled_line')?.textContent as string;
		expect(bare.includes('pr_cancelled_stock') || bare.includes('pr_cancelled_entry')).toBe(false);
		expect(page.stockBack(doc({ lines: [line({ soldBy: 'metre', quantity: 25 }), line()] }) as never)).toBe(3);
	});
});

describe('the purchasing gateway for B7-ED5', () => {
	it('reads the undo checks for a day and cancels a return', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PurchasingGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/purchase-returns`;
		gateway.returnUndoChecks('pr/1', '2026-12-22').subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}/pr%2F1/undo?on=2026-12-22`).flush(
			{},
		);
		gateway.undoReturn('pr_1', {} as never).subscribe();
		http.expectOne((req) => req.method === 'POST' && req.url === `${api}/pr_1/undo`).flush({});
		http.verify();
	});
});
