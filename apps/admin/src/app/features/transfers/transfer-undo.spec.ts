import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { TransferBackPopup } from './transfer-back-popup';
import { transferStatusKey } from './transfer-format';
import { TransferPage } from './transfer-page';
import { TransferUndoPopup } from './transfer-undo-popup';
import { TransfersListPage } from './transfers-list';

/** B7-ED5 (brief "Refunds, fees and draft entries", round 7): a transfer cancelled in transit, and Transfer back. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount<T>(component: Type<T>, gateway: Record<string, unknown>, options: { answers?: unknown[] } = {}) {
	const queue = [...(options.answers ?? [])];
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
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: active },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: router },
			{ provide: AuthStore, useValue: { permissions: signal(['transfer.manage', 'transfer.index']) } },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'tr1' })) } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, modals, instance, active, router, notifier };
}

const line = (id: string, patch: Record<string, unknown> = {}) => ({
	lineId: id,
	variantId: `v_${id}`,
	productId: `p_${id}`,
	sku: `ST-${id.toUpperCase()}`,
	title: `Item ${id}`,
	hsn: '5007',
	soldBy: 'piece',
	quantity: 2,
	packed: 2,
	arrived: null,
	damaged: null,
	note: '',
	drawn: [],
	valueINR: 2_928.36,
	holdId: null,
	...patch,
});
/** TR/26-27/000001 as drawn: Kolkata warehouse → Madhyamgram store (test), 2 pieces at ₹2,928.36, in transit. */
const transit = (patch: Record<string, unknown> = {}) => ({
	id: 'tr1',
	number: 'TR/26-27/000001',
	status: 'in_transit',
	fromLocationId: 'loc_kol',
	toLocationId: 'loc_mad',
	fromName: 'Kolkata warehouse',
	toName: 'Madhyamgram store (test)',
	pieces: 2,
	lines: [line('a')],
	neededBy: null,
	forOrderId: null,
	forOrderNumber: null,
	note: '',
	crossGstin: false,
	sealNumber: 'SL-40921',
	boxes: null,
	photoAssetIds: [],
	vehicle: '',
	ewayBillNumber: null,
	challanNumber: 'DC/26-27/000001',
	branchInvoice: null,
	valueINR: 2_928.36,
	short: null,
	rejectReason: null,
	undo: null,
	backOf: null,
	sentBackBy: [],
	voucherIds: ['jv_1'],
	timeline: [
		{ status: 'requested', at: '2026-05-07T05:00:00.000Z', by: 'u', byName: null },
		{ status: 'packing', at: '2026-12-22T00:04:00.000Z', by: 'u', byName: null },
		{ status: 'in_transit', at: '2026-12-22T00:04:00.000Z', by: 'u', byName: null },
	],
	requestedBy: 'u',
	version: 3,
	createdAt: '2026-05-07T05:00:00.000Z',
	updatedAt: '2026-12-22T00:04:00.000Z',
	may: { decide: false, pack: false, receive: true, cancel: false, ewayBill: true, undo: true, back: false },
	ewayBillFromINR: 50_000,
	ewayBillNeeded: false,
	asOf: '2026-12-22T06:00:00.000Z',
	estimatedValueINR: 2_928.36,
	...patch,
});
const checks = (patch: Record<string, unknown> = {}) => ({
	on: '2026-12-22',
	leftOn: '2026-12-22',
	received: false,
	crossGstin: false,
	eway: 'none',
	ewayCancelUntil: null,
	booksOpen: true,
	dispatchEntry: 'JV/26-27/000237',
	allowed: true,
	...patch,
});

describe('Cancel the transfer in transit (B7-ED5)', () => {
	it('checks it for the day, offers both answers, and cancels with the reason as drawn', async () => {
		const gateway = {
			undoChecks: vi.fn(() => of(checks())),
			undo: vi.fn(() => of({ id: 'tr1', status: 'cancelled' })),
		};
		const { fixture, page, active } = mount(TransferUndoPopup, gateway);
		await page.start(transit() as never);
		fixture.detectChanges();
		const text = () => fixture.nativeElement.textContent as string;
		for (const word of [
			'tr_undo_title',
			'tr_undo_info',
			'tr_undo_check_received',
			'tr_undo_eway_none_under',
			'tr_undo_check_books',
			'cn_open',
			'tr_undo_never_left',
			'tr_undo_return',
			'cn_why_logged',
			'tr_undo_stock',
			'tr_undo_books',
			'tr_undo_challan_cancelled',
			'tr_undo_timeline_cancelled',
			'tr_undo_keep',
		])
			expect(text()).toContain(word);
		expect(text()).not.toContain('tr_undo_check_gstin');
		expect(page.items()).toBe('+2 ST-A');
		page.transfer.set(transit({ lines: [line('a'), line('m', { soldBy: 'metre', quantity: 25 })] }) as never);
		expect(page.items()).toBe('+2 ST-A, +2.5 m ST-M');
		page.transfer.set(transit() as never);
		expect(gateway.undoChecks).toHaveBeenLastCalledWith('tr1', page.day());
		const confirm = () => fixture.nativeElement.querySelector('#tr_undo_confirm') as HTMLButtonElement;
		expect(confirm().disabled).toBe(true);
		page.reason.set('Dispatched to the wrong store; the parcel never left the warehouse.');
		fixture.detectChanges();
		expect(confirm().disabled).toBe(false);
		confirm().click();
		await settle(fixture);
		expect(gateway.undo).toHaveBeenCalledWith('tr1', {
			how: 'never_left',
			on: null,
			vehicle: '',
			reason: 'Dispatched to the wrong store; the parcel never left the warehouse.',
			version: 3,
		});
		expect(active.close).toHaveBeenCalledWith({ id: 'tr1', status: 'cancelled' });
	});

	it('"Return to sender" asks the day they came back on the theme’s date picker, where, and by what', async () => {
		const gateway = {
			undoChecks: vi.fn(() => of(checks({ on: '2026-12-21' }))),
			undo: vi.fn(() => of({ id: 'tr1', status: 'cancelled', undo: { how: 'returned' } })),
		};
		const { fixture, page } = mount(TransferUndoPopup, gateway);
		await page.start(transit() as never);
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#tr_undo_returned') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await settle(fixture);
		expect(page.how()).toBe('returned');
		expect(fixture.nativeElement.querySelector('app-period-picker#tr_undo_on')).not.toBeNull();
		expect((fixture.nativeElement.querySelector('#tr_undo_back_to') as HTMLSelectElement).disabled).toBe(true);
		await page.pickDay({ from: '2026-12-21', to: '2026-12-21' } as never);
		await page.pickDay({ from: null } as never);
		expect([page.cameBackOn(), page.day()]).toEqual(['2026-12-21', '2026-12-21']);
		expect(gateway.undoChecks).toHaveBeenLastCalledWith('tr1', '2026-12-21');
		page.vehicle.set(' WB 02 AK 4417 ');
		page.reason.set('Madhyamgram store was shut; the van brought the parcel back.');
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of ['tr_undo_stock_on', 'tr_undo_challan_returned', 'tr_undo_timeline_returned'])
			expect(text).toContain(word);
		await page.confirm();
		expect(gateway.undo).toHaveBeenCalledWith('tr1', {
			how: 'returned',
			on: '2026-12-21',
			vehicle: 'WB 02 AK 4417',
			reason: 'Madhyamgram store was shut; the van brought the parcel back.',
			version: 3,
		});
		(fixture.nativeElement.querySelector('#tr_undo_never_left') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await settle(fixture);
		expect(page.how()).toBe('never_left');
	});

	it('shows each refusal red, keeps the confirm off, and words a refusal the server makes', async () => {
		const gateway = {
			undoChecks: vi.fn(() =>
				of(
					checks({
						received: true,
						crossGstin: true,
						eway: 'live',
						ewayCancelUntil: '2026-12-23T00:04:00.000Z',
						booksOpen: false,
						dispatchEntry: null,
						allowed: false,
					}),
				),
			),
			undo: vi.fn(() => throwError(() => ({ error: { message: 'transfer_undo_books_locked' } }))),
		};
		const { fixture, page } = mount(TransferUndoPopup, gateway);
		const t = transit({
			crossGstin: true,
			branchInvoice: { number: 'TI/26-27/000009' },
			challanNumber: null,
		});
		await page.start(t as never);
		page.reason.set('A good reason');
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of ['tr_undo_check_gstin', 'tr_undo_gstin_no', 'tr_undo_eway_live', 'cn_yes', 'cn_closed'])
			expect(text).toContain(word);
		expect(text).toContain('tr_branch_invoice');
		expect(fixture.nativeElement.querySelectorAll('.status-danger').length).toBe(4);
		expect((fixture.nativeElement.querySelector('#tr_undo_confirm') as HTMLButtonElement).disabled).toBe(true);
		await page.confirm();
		expect(gateway.undo).not.toHaveBeenCalled();
		// The words for the e-way bill row: too old, none with no limit in force, none above the limit.
		const c = checks() as never;
		expect(page.ewayWords(t as never, { ...(c as object), eway: 'too_old' } as never).key).toBe(
			'tr_undo_eway_too_old',
		);
		expect(page.ewayWords(transit({ ewayBillFromINR: null }) as never, c).key).toBe('tr_undo_eway_none');
		// To another GSTIN the API judges it with its tax: ₹49,000 of goods and 5% on them are above ₹50,000.
		expect(page.ewayWords(transit({ valueINR: 49_000, ewayBillNeeded: true }) as never, c).key).toBe(
			'tr_undo_eway_none',
		);
		expect(page.ewayWords(transit({ valueINR: 50_000 }) as never, c)).toEqual({
			key: 'tr_undo_eway_none_under',
			params: { from: '₹50,000' },
		});
		page.checks.set(checks() as never);
		await page.confirm();
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_undo_books_locked', params: {} });
		expect(page.busy()).toBe(false);
	});

	it('does nothing before it knows the transfer', async () => {
		const gateway = { undoChecks: vi.fn(), undo: vi.fn() };
		const { page } = mount(TransferUndoPopup, gateway);
		await page.check();
		await page.confirm();
		expect([gateway.undoChecks, gateway.undo].map((f) => f.mock.calls.length)).toEqual([0, 0]);
		expect(page.items()).toBe('');
	});
});

/** TR/25-26/000001 as drawn: Kolkata warehouse → Sreerampore warehouse, 20 + 10 pieces received, ₹13,920. */
const received = (patch: Record<string, unknown> = {}) =>
	transit({
		id: 'trr',
		number: 'TR/25-26/000001',
		status: 'received',
		toName: 'Sreerampore warehouse',
		pieces: 30,
		lines: [
			line('p', { quantity: 20, arrived: 20, title: 'Teal Bandhani Print Printed Kalamkari Saree · single' }),
			line('q', {
				quantity: 10,
				arrived: 10,
				title: 'Onion Pink Mirror Yoke Party Wear Unstitched Suit Material',
			}),
		],
		valueINR: 13_920,
		may: { decide: false, pack: false, receive: false, cancel: false, ewayBill: false, undo: false, back: true },
		back: {
			route: 'challan',
			nextNumber: 'TR/26-27/000008',
			rates: [],
			lines: [
				{
					lineId: 'p',
					hsn: '5407',
					received: 20,
					free: 20,
					most: 20,
					layers: [{ quantity: 20, unitCostINR: 464 }],
				},
				{
					lineId: 'q',
					hsn: '5407',
					received: 10,
					free: 10,
					most: 10,
					layers: [{ quantity: 10, unitCostINR: 464 }],
				},
			],
		},
		...patch,
	});

describe('Transfer back (B7-ED5)', () => {
	it('offers what came, capped at what is free there now, and starts packing a new transfer the other way', async () => {
		const gateway = { back: vi.fn(() => of({ id: 'tr8', number: 'TR/26-27/000008' })) };
		const { fixture, page, active } = mount(TransferBackPopup, gateway);
		page.start(received() as never);
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'tr_back_title',
			'tr_back_info',
			'Sreerampore warehouse → Kolkata warehouse.',
			'tr_send_route_challan',
			'tr_back_received',
			'tr_back_free',
			'tr_back_send',
			'tr_back_note',
			'tr_back_stock',
			'tr_back_books_challan',
			'tr_back_docs_challan',
			'tr_back_eway_not_needed',
			'tr_back_link',
			'tr_send_keep',
		])
			expect(text).toContain(word);
		expect([page.pieces(), page.valueINR(), page.note()]).toEqual([30, 13_920, 'tr_back_note_default']);
		// Each piece is a card on a phone and a tablet, a table row on a desktop.
		expect(fixture.nativeElement.querySelectorAll('.d-lg-none .rounded.border').length).toBe(2);
		// B11-TRBACK: on a desktop the item takes the spare width, the two counts are narrow and right-aligned, and the
		// Send back box is a fixed narrow width with room after it, its cost note under it, left-aligned.
		const heads = [...fixture.nativeElement.querySelectorAll('table thead th')] as HTMLElement[];
		expect(heads.map((th) => [th.className, th.style.width])).toEqual([
			['holds-name text-start', ''],
			['holds-count text-end', '150px'],
			['holds-count text-end', '150px'],
			['holds-entry text-start', '180px'],
		]);
		const cells = [...fixture.nativeElement.querySelectorAll('table tbody tr:first-child td')] as HTMLElement[];
		expect(cells.map((td) => td.className)).toEqual([
			'text-start',
			'text-end text-nowrap',
			'text-end text-nowrap',
			'text-start',
		]);
		const rowBox = cells[3]!.querySelector('input') as HTMLInputElement;
		expect([
			rowBox.className.includes('w-auto'),
			rowBox.classList.contains('form-control-sm'),
			rowBox.style.width,
		]).toEqual([false, true, '112px']);
		// Round 10: the boxes carry no max, so the browser keeps them as wide as drawn; a number past the cap goes back
		// to the cap in the box too.
		const boxes = [...fixture.nativeElement.querySelectorAll('input[type="number"]')] as HTMLInputElement[];
		expect([boxes.length, boxes.some((b) => b.hasAttribute('max'))]).toEqual([4, false]);
		expect(text).not.toContain('tr_back_uncosted');
		const offer = (received()['back'] as { lines: never[] }).lines[0] as never;
		const box = { value: '99' };
		page.setSend(offer, 99, box);
		expect([page.sendOf(page.rows()[0]!.line), box.value]).toEqual([20, '20']);
		box.value = '';
		page.setSend(offer, null, box);
		expect([page.sendOf(page.rows()[0]!.line), box.value]).toEqual([0, '']);
		box.value = '7';
		page.setSend(offer, 7, box);
		expect([page.sendOf(page.rows()[0]!.line), box.value]).toEqual([7, '7']);
		page.setSend(offer, -3);
		page.setSend(offer, 'x' as never);
		expect(page.sendOf(page.rows()[0]!.line)).toBe(0);
		page.setSend(offer, 5);
		expect([page.pieces(), page.valueINR()]).toEqual([15, 6_960]);
		page.note.set(' Back from TR/25-26/000001 ');
		(fixture.nativeElement.querySelector('#tr_back_confirm') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.back).toHaveBeenCalledWith('trr', {
			lines: [
				{ lineId: 'p', quantity: 5 },
				{ lineId: 'q', quantity: 10 },
			],
			note: 'Back from TR/25-26/000001',
		});
		expect(active.close).toHaveBeenCalledWith({ id: 'tr8', number: 'TR/26-27/000008' });
	});

	it('words a branch invoice route and an e-way bill needed, counts a length once, and keeps a refusal in words', async () => {
		const gateway = {
			back: vi.fn(() => throwError(() => ({ error: { message: 'transfer_not_enough_stock:ST-P' } }))),
		};
		const { fixture, page } = mount(TransferBackPopup, gateway);
		const t = received({
			ewayBillFromINR: 1_000,
			lines: [line('p', { arrived: 2 }), line('m', { soldBy: 'metre', quantity: 25, arrived: 25 }), line('z')],
			back: {
				route: 'igst',
				nextNumber: 'TR/26-27/000008',
				rates: [],
				lines: [
					{
						lineId: 'p',
						hsn: null,
						received: 2,
						free: 2,
						most: 2,
						layers: [{ quantity: 1, unitCostINR: 600 }],
					},
					{
						lineId: 'm',
						hsn: null,
						received: 25,
						free: 25,
						most: 25,
						layers: [{ quantity: 25, unitCostINR: 40 }],
					},
				],
			},
		});
		page.start(t as never);
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'tr_send_route_igst',
			'tr_back_books_invoice',
			'tr_back_docs_invoice',
			'tr_back_eway_needed',
		])
			expect(text).toContain(word);
		// The line with no offer is left out; the metre length counts as one piece. Round 10: 2 may go back of p but its
		// layers carry 1, so 1 is offered (Dispatch refuses a piece with no recorded cost), never 2 with one at ₹0.
		expect([page.rows().length, page.pieces(), page.valueINR()]).toEqual([2, 2, 1_600]);
		expect([page.costed(page.rows()[0]!.offer), page.uncosted(page.rows()[0]!.offer)]).toEqual([1, 1]);
		expect(text).toContain('tr_back_uncosted');
		// B11-TRBACK: on a desktop the cost note sits under the Send back box, in its left-aligned cell.
		const sendCell = fixture.nativeElement.querySelector('table tbody tr:first-child td:last-child') as HTMLElement;
		expect([sendCell.className, sendCell.firstElementChild?.tagName, sendCell.lastElementChild?.className]).toEqual(
			['text-start', 'INPUT', 'help-text d-block mt-1'],
		);
		page.setSend(page.rows()[0]!.offer, 2);
		expect([page.sendOf(page.rows()[0]!.line), page.valueINR()]).toEqual([1, 1_600]);
		expect(page.ewayKey({ ...t, ewayBillFromINR: null } as never)).toBeNull();
		expect([page.rupees(null), page.text(25, 'metre')]).toEqual(['—', '2.5 m']);
		await page.confirm();
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_not_enough_stock', params: { sku: 'ST-P' } });
		page.setSend(page.rows()[0]!.offer, 0);
		page.setSend(page.rows()[1]!.offer, 0);
		expect(page.ready()).toBe(false);
		await page.confirm();
		expect(gateway.back).toHaveBeenCalledTimes(1);
	});

	it('judges the e-way bill of what is typed as Dispatch will: with its tax to another GSTIN, and only above the limit', () => {
		const { page } = mount(TransferBackPopup, {});
		const rate = (code: string, ratePercent: number) => ({
			key: `gst_${code}`,
			name: code,
			code,
			ratePercent,
			from: '2025-09-22',
			to: null,
		});
		/** What the sentence says for pieces of this cost sent back on this route. */
		const said = (route: string, costs: number[], limit: number | null = 50_000) => {
			const ids = costs.map((_, at) => `l${at}`);
			const t = received({
				ewayBillFromINR: limit,
				lines: ids.map((id) => line(id, { quantity: 1, arrived: 1 })),
				back: {
					route,
					nextNumber: 'TR/26-27/000008',
					rates: [rate('5007', 5), rate('5301', 0)],
					lines: ids.map((lineId, at) => ({
						lineId,
						hsn: at === 1 ? '5301' : '5007',
						received: 1,
						free: 1,
						most: 1,
						layers: [{ quantity: 1, unitCostINR: costs[at] }],
					})),
				},
			});
			page.start(t as never);
			return page.ewayKey(t as never);
		};
		const [no, yes] = ['tr_back_eway_not_needed', 'tr_back_eway_needed'];
		// ₹49,000 of goods: none on a challan; with 5% on a branch invoice ₹51,450, in one State or another.
		expect(['challan', 'cgst_sgst', 'igst'].map((route) => said(route, [49_000]))).toEqual([no, yes, yes]);
		// Exactly the limit needs none, a paisa above it does: at cost, and with the tax.
		expect([said('challan', [50_000]), said('challan', [50_000.01])]).toEqual([no, yes]);
		expect([said('igst', [47_619.05]), said('igst', [47_619.06])]).toEqual([no, yes]);
		// Goods at no rate count at their cost beside taxed ones: ₹42,000 and ₹8,000.
		expect([said('igst', [40_000, 8_000]), said('igst', [40_000, 8_000.01])]).toEqual([no, yes]);
		// Pieces that stay here don't count.
		expect(said('challan', [50_000, 5_000])).toBe(yes);
		page.setSend(page.rows()[1]!.offer, 0);
		expect(page.ewayKey(page.transfer() as never)).toBe(no);
		expect(said('igst', [49_000], null)).toBeNull();
		expect(page.ewayKey(received({ back: undefined }) as never)).toBeNull();
	});

	it('shows nothing without an offer, and does nothing before it knows the transfer', async () => {
		const gateway = { back: vi.fn() };
		const { fixture, page } = mount(TransferBackPopup, gateway);
		await page.confirm();
		page.start(received({ back: undefined }) as never);
		fixture.detectChanges();
		expect(fixture.nativeElement.querySelector('.modal-body')).toBeNull();
		expect([page.rows(), page.quantities()]).toEqual([[], {}]);
		expect(page.sendOf(line('zz') as never)).toBe(0);
		expect(gateway.back).not.toHaveBeenCalled();
	});
});

describe('the transfer page, turned round and sent back (B7-ED5)', () => {
	it('offers Cancel the transfer in transit through the pop-up, and says which way it was undone', async () => {
		const t = transit();
		const gateway = { one: vi.fn(() => of(t)) };
		const answers = [
			{ id: 'tr1', undo: { how: 'never_left' } },
			{ id: 'tr1', undo: { how: 'returned' } },
		];
		const { fixture, page, modals, instance, notifier } = mount(TransferPage, gateway, { answers });
		await settle(fixture);
		(fixture.nativeElement.querySelector('#tr_cancel') as HTMLButtonElement).click();
		await settle(fixture);
		expect(modals.open).toHaveBeenCalledWith(TransferUndoPopup, { centered: true, size: 'lg' });
		expect(instance.start).toHaveBeenCalledWith(t);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_done_undone');
		await page.openUndo(t as never);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_done_returned');
		await page.openUndo(t as never);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(2);
	});

	it('reads as a cancelled transfer after "The goods never left": Pieces back, challan cancelled, what moved', async () => {
		const done = transit({
			status: 'cancelled',
			rejectReason: 'Dispatched to the wrong store; the parcel never left the warehouse.',
			undo: { how: 'never_left', on: '2026-12-22', vehicle: '', reason: 'x', at: '', by: 'u', voucherId: 'jv_2' },
			may: {
				decide: false,
				pack: false,
				receive: false,
				cancel: false,
				ewayBill: false,
				undo: false,
				back: false,
			},
			entries: { dispatch: 'JV/26-27/000237', undo: 'JV/26-27/000238' },
		});
		const { fixture, page } = mount(TransferPage, { one: vi.fn(() => of(done)) });
		await settle(fixture);
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'tr_status_cancelled',
			'Dispatched to the wrong store',
			'tr_pieces_title',
			'tr_sent',
			'tr_back_at',
			'₹2,928.36',
			'tr_challan_cancelled',
			'tr_eway_not_needed',
			'tr_effect_stock_undone_same',
			'tr_effect_books_undone',
		])
			expect(text).toContain(word);
		expect(fixture.nativeElement.querySelector('#tr_cancel')).toBeNull();
		expect(page.undoneStock(done as never, done['undo'] as never).params).toMatchObject({
			left: '22 Dec 2026',
			on: '22 Dec 2026',
		});
		// Returned on a later day, with no In transit step kept and no entry numbers: the other words, and dashes.
		const back = {
			...done,
			undo: { ...(done['undo'] as object), how: 'returned', on: '2026-12-24' },
			timeline: [],
			entries: undefined,
			lines: [line('a', { valueINR: null })],
		};
		const shown = mount(TransferPage, { one: vi.fn(() => of(back)) });
		await settle(shown.fixture);
		const words = shown.fixture.nativeElement.textContent as string;
		for (const word of ['tr_status_returned', 'tr_effect_stock_undone', 'tr_effect_books_returned', '—'])
			expect(words).toContain(word);
		expect(words).not.toContain('tr_challan_cancelled');
		expect(shown.page.undoneStock(back as never, back.undo as never).key).toBe('tr_effect_stock_undone');
	});

	it('offers Transfer back once received, goes to the new transfer, and links the two both ways', async () => {
		const t = received({ backOf: { id: 'tr0', number: 'TR/24-25/000003' } });
		const sent = { id: 'tr8', number: 'TR/26-27/000008' };
		const { fixture, page, modals, instance, router } = mount(
			TransferPage,
			{ one: vi.fn(() => of(t)) },
			{
				answers: [sent],
			},
		);
		await settle(fixture);
		(fixture.nativeElement.querySelector('#tr_back') as HTMLButtonElement).click();
		await settle(fixture);
		expect(modals.open).toHaveBeenCalledWith(TransferBackPopup, { centered: true, size: 'lg' });
		expect(instance.start).toHaveBeenCalledWith(t);
		expect(router.navigate).toHaveBeenCalledWith(['/transfers', 'tr8']);
		await page.openBack(t as never);
		expect(router.navigate).toHaveBeenCalledTimes(1);
		expect(fixture.nativeElement.querySelector('#tr_back_of')?.textContent).toContain('TR/24-25/000003');
		expect(fixture.nativeElement.querySelector('#tr_sent_back_by')).toBeNull();
		const linked = mount(TransferPage, {
			one: vi.fn(() => of(received({ sentBackBy: [{ id: 'tr8', number: 'TR/26-27/000008' }] }))),
		});
		await settle(linked.fixture);
		expect(linked.fixture.nativeElement.querySelector('#tr_sent_back_by')?.textContent).toContain(
			'TR/26-27/000008',
		);
	});

	it('names a transfer returned to its sender in the list too', async () => {
		expect(transferStatusKey({ status: 'cancelled', undo: { how: 'returned' } } as never)).toBe(
			'tr_status_returned',
		);
		expect(transferStatusKey({ status: 'cancelled', undo: null } as never)).toBe('tr_status_cancelled');
		const rows = [transit({ status: 'cancelled', undo: { how: 'returned' } })];
		const { fixture, page } = mount(TransfersListPage, {
			list: vi.fn(() => of({ items: rows, total: 1, counts: { all: 1 } })),
		});
		await settle(fixture);
		expect(page.tableConfig().data[0]!['statusHtml']).toContain('tr_status_returned');
	});
});

describe('the transfers gateway for B7-ED5', () => {
	it('calls the undo checks, the undo and Transfer back, and words their refusals', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(TransfersGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/transfers`;
		const calls: [() => unknown, string, string][] = [
			[() => gateway.undoChecks('t', '2026-12-22'), 'GET', '/t/undo?on=2026-12-22'],
			[() => gateway.undo('t', {} as never), 'POST', '/t/undo'],
			[() => gateway.back('t', {} as never), 'POST', '/t/back'],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			http.expectOne((req) => req.method === method && req.urlWithParams === api + path).flush({});
		}
		http.verify();
		for (const code of [
			'transfer_undo_received',
			'transfer_undo_branch_invoice',
			'transfer_undo_eway_live',
			'transfer_undo_eway_too_old',
			'transfer_undo_date_range',
			'transfer_undo_date_needed',
			'transfer_undo_books_locked',
			'transfer_back_not_received',
			'transfer_back_nothing',
		])
			expect(transferProblemKey(code)).toEqual({ key: `tr_problem_${code}`, params: {} });
		expect(transferProblemKey('transfer_back_too_many:ST-P')).toEqual({
			key: 'tr_problem_transfer_back_too_many',
			params: { sku: 'ST-P' },
		});
	});
});
