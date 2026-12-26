import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderMakeInvoice } from './order-make-invoice';
import { OrderStockOutNotes } from './order-stock-out-notes';

import type { AdminOrderDetail, StockOutNoteView } from '@saha-textile/contracts';

const h = vi.hoisted(() => ({ opened: [] as Blob[] }));
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	openPdf: (blob: Blob) => void h.opened.push(blob),
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const row = (
	rowId: string,
	over: Partial<StockOutNoteView['rows'][number]> = {},
): StockOutNoteView['rows'][number] => ({
	rowId,
	lineId: rowId.split('~')[0] as string,
	variantId: 'v',
	quantity: 1,
	check: 'unchecked',
	reason: null,
	comment: '',
	photoAssetIds: [],
	outcome: null,
	checkedBy: null,
	checkedAt: null,
	title: 'Maroon Handloom Tant Saree',
	sku: 'TANT-MAR-01',
	imageUrl: null,
	unitPriceINR: 2100,
	amountINR: 2100,
	spare: 0,
	...over,
});
const note = (over: Partial<StockOutNoteView> = {}): StockOutNoteView => ({
	id: 'sn_1',
	number: 'SN/26-27/000001',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-257560',
	locationId: 'loc_bar',
	locationName: 'Barasat warehouse',
	status: 'open',
	rows: [row('a~1'), row('b~1', { quantity: 25 })],
	printedAt: null,
	printedBy: null,
	invoiceId: null,
	createdAt: '2026-12-22T00:40:00.000Z',
	createdBy: null,
	updatedAt: '2026-12-22T00:40:00.000Z',
	revision: 2,
	ready: false,
	counts: { checked: 0, good: 0, cantGo: 0, of: 2 },
	lastCheck: null,
	preview: {
		piecesINR: 4200,
		deliveryINR: 0,
		totalINR: 4200,
		paidINR: 6300,
		leftINR: 2100,
		invoiceNumber: 'TI/26-27/000002',
	},
	...over,
});

describe('the stock-out note card (Order to Invoice brief, pictures 1 and 7)', () => {
	function card(
		options: { notes?: StockOutNoteView[]; put?: () => unknown; permissions?: string[]; picked?: unknown } = {},
	) {
		const http = {
			get: vi.fn((url: string) =>
				url.endsWith('/pdf') ? of(new Blob(['%PDF'])) : of(options.notes ?? [note()]),
			),
			// Each save answers the note with its next revision, as the server does.
			put: vi.fn(options.put ?? (() => of({ revision: 3 }))),
			post: vi.fn(() => of({ nothingToSend: false })),
		};
		const notifier = { showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() };
		const popup = { componentInstance: { start: vi.fn() }, result: Promise.resolve(options.picked) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: HttpClient, useValue: http },
				{ provide: NgbModal, useValue: { open: vi.fn(() => popup) } },
				{ provide: NotificationService, useValue: notifier },
				{ provide: TranslocoService, useValue: { translate: t } },
				{
					provide: AuthStore,
					useValue: { permissions: () => options.permissions ?? ['order.check', 'order.invoice'] },
				},
			],
		});
		TestBed.overrideComponent(OrderStockOutNotes, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(OrderStockOutNotes);
		fixture.componentRef.setInput('orderId', 'ord_1');
		fixture.detectChanges();
		return { c: fixture.componentInstance, http, notifier, popup };
	}
	const sent = (http: { put: ReturnType<typeof vi.fn> }) => http.put.mock.calls.at(-1)?.[1];
	/** The card with its notes read, as staff see it before they mark anything. */
	async function read(options: Parameters<typeof card>[0] = {}) {
		const made = card(options);
		await vi.waitFor(() => expect(made.c.shown().length).toBeGreaterThan(0));
		return made;
	}
	/** Every save sent and the read after the last one done. */
	const settled = (c: OrderStockOutNotes) => vi.waitFor(() => expect(c.saving()).toBe(false));

	it('lists the open notes and says when several places each make their own invoice', async () => {
		const { c } = card({ notes: [note(), note({ id: 'sn_2', status: 'invoiced' })] });
		// Before the notes arrive: none, and not several.
		expect([c.shown(), c.several()]).toEqual([[], false]);
		await vi.waitFor(() => expect(c.shown()).toHaveLength(2));
		// Picture 3: an invoiced note folds to one line naming what couldn't go.
		const folded = note({
			status: 'invoiced',
			rows: [
				row('a~1', { check: 'good' }),
				row('c~1', { check: 'cant_go', comment: 'Tear near border', title: 'Cream Kalamkari Print Saree' }),
				row('d~1', { check: 'cant_go', title: 'Teal' }),
			],
		});
		expect(c.leftWords(folded)).toBe('Cream Kalamkari Print Saree, “Tear near border”; Teal');
		expect(c.several()).toBe(true);
		expect([c.canCheck(), c.canInvoice(), c.canMark(note())]).toEqual([true, true, true]);
		// A place the person doesn't work at is looked at, not marked: the server says so with the note (OA-18).
		expect(c.canMark(note({ mine: false }))).toBe(false);
		expect(c.pieces(note())).toBe(26);
		// Order › Update alone no longer marks or invoices: the server asks Check pieces and Make the tax invoice.
		const looking = card({ permissions: ['order.update'] }).c;
		expect([looking.canCheck(), looking.canInvoice()]).toEqual([false, false]);
	});

	it('marks a piece Good, or Can’t go starting as damaged and left out, keeping what was chosen', async () => {
		const { c, http } = await read();
		c.choose('sn_1', 'a~1', { check: 'good' });
		// Shown at once, before the server answers.
		expect(c.markOf(note().rows[0] as never).check).toBe('good');
		await settled(c);
		expect(http.put).toHaveBeenCalledWith(
			expect.stringContaining('/stock-out-notes/sn_1/rows/a~1'),
			expect.anything(),
		);
		expect(sent(http)).toEqual({
			check: 'good',
			reason: null,
			comment: '',
			photoAssetIds: [],
			outcome: null,
			revision: 2,
		});
		c.choose('sn_1', 'a~1', { check: 'cant_go' });
		await settled(c);
		expect(sent(http)).toMatchObject({ check: 'cant_go', reason: 'damaged', outcome: 'leave_out' });
		expect(c.busy()).toBeNull();
	});

	it('sends two quick saves one after another, the second over the first one’s answer (OA-03)', async () => {
		const { c, http } = await read();
		// A comment saved as the box loses focus, and the next piece marked by the click that took the focus.
		c.choose('sn_1', 'a~1', { check: 'cant_go', comment: 'Tear near border' });
		c.choose('sn_1', 'b~1', { check: 'good' });
		await settled(c);
		const writes = http.put.mock.calls.map((call) => (call as unknown[])[1] as { revision: number });
		expect(writes.map((write) => write.revision)).toEqual([2, 3]);
		expect(c.marks()).toEqual({});
	});

	it('waits for a note before saving "Other", then saves it with the note and what was chosen meanwhile', async () => {
		const { c, http } = await read();
		const piece = note().rows[0] as StockOutNoteView['rows'][number];
		c.choose('sn_1', 'a~1', { check: 'cant_go', reason: 'other' });
		expect(http.put).not.toHaveBeenCalled();
		expect(c.markOf(piece).reason).toBe('other');
		// OA-17: "what happens" chosen before the note is typed keeps "Other".
		c.choose('sn_1', 'a~1', { check: 'cant_go', outcome: 'swap' });
		expect(http.put).not.toHaveBeenCalled();
		c.choose('sn_1', 'a~1', { check: 'cant_go', comment: 'Wrong colour' });
		await settled(c);
		expect(sent(http)).toMatchObject({ reason: 'other', outcome: 'swap', comment: 'Wrong colour' });
		expect(c.marks()).toEqual({});
	});

	it('adds photos from the file manager, at most six, and does nothing when none are picked', async () => {
		const piece = row('a~1', { check: 'cant_go', reason: 'damaged', photoAssetIds: ['img_1'] });
		const picked = await read({
			notes: [note({ rows: [piece] })],
			picked: [{ assetId: 'img_2', name: 'tear.jpg' }],
		});
		await picked.c.addPhotos('sn_1', 'a~1');
		expect(picked.popup.componentInstance.start).toHaveBeenCalledWith(
			expect.objectContaining({ max: 6, already: 1 }),
		);
		await settled(picked.c);
		expect(sent(picked.http)).toMatchObject({ photoAssetIds: ['img_1', 'img_2'] });
		const closed = await read({ notes: [note({ rows: [piece] })] });
		closed.popup.result = Promise.reject(new Error('dismissed'));
		await closed.c.addPhotos('sn_1', 'a~1');
		expect(closed.http.put).not.toHaveBeenCalled();
		const none = await read({ notes: [note({ rows: [piece] })], picked: null });
		await none.c.addPhotos('sn_1', 'a~1');
		expect(none.http.put).not.toHaveBeenCalled();
	});

	it('prints the note, and says why a mark or a print was refused', async () => {
		const { c } = card();
		await c.print(note());
		expect(h.opened).toHaveLength(1);
		for (const [message, key] of [
			['stock_out_note_changed', 'sn_changed'],
			['stock_out_note_closed', 'sn_closed_meanwhile'],
			['location_out_of_scope', 'ships_from_out_of_scope'],
			['other', 'sn_failed'],
		]) {
			const refused = await read({ put: () => throwError(() => ({ error: { error: { message } } })) });
			refused.c.choose('sn_1', 'a~1', { check: 'good' });
			await settled(refused.c);
			expect(refused.notifier.showError).toHaveBeenCalledWith(key);
			// The radios follow the note again, as read.
			expect(refused.c.marks()).toEqual({});
		}
		const broken = card();
		broken.http.get.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await broken.c.print(note());
		expect(broken.notifier.showError).toHaveBeenCalledWith('sn_print_failed');
	});

	it('marks and adds photos to nothing before its notes are read, nor on a piece that has gone', async () => {
		const early = card();
		early.c.choose('sn_1', 'a~1', { check: 'good' });
		await early.c.addPhotos('sn_1', 'a~1');
		const { c, http, popup } = await read();
		c.choose('sn_1', 'z~9', { check: 'good' });
		await c.addPhotos('sn_9', 'a~1');
		expect([early.c.marks(), c.marks(), popup.componentInstance.start.mock.calls]).toEqual([{}, {}, []]);
		// The piece went from the note while the file manager was open.
		let choose = (_picked: unknown) => {};
		popup.result = new Promise((done) => (choose = done));
		const photos = c.addPhotos('sn_1', 'a~1');
		http.get.mockReturnValue(of([note({ rows: [row('b~1')] })]) as never);
		await c.notes.refetch();
		await vi.waitFor(() => expect(c.shown()[0]?.rows.map((r) => r.rowId)).toEqual(['b~1']));
		choose([{ assetId: 'img_1', name: 'tear.jpg' }]);
		await photos;
		expect([early.http.put.mock.calls, http.put.mock.calls]).toEqual([[], []]);
	});

	it('sends one save for a piece marked twice at once: the last thing chosen', async () => {
		const { c, http } = await read();
		c.choose('sn_1', 'a~1', { check: 'cant_go' });
		c.choose('sn_1', 'a~1', { check: 'good' });
		await settled(c);
		expect(http.put.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
			expect.objectContaining({ check: 'good' }),
		]);
	});

	it('keeps a mark made while the notes are read again, and saves it over the last answer', async () => {
		const { c, http } = await read();
		const client = TestBed.inject(QueryClient);
		vi.spyOn(client, 'invalidateQueries').mockImplementationOnce(async () => {
			c.choose('sn_1', 'b~1', { check: 'good' });
		});
		c.choose('sn_1', 'a~1', { check: 'good' });
		await settled(c);
		expect(http.put.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
			expect.stringContaining('/rows/a~1'),
			expect.stringContaining('/rows/b~1'),
		]);
		expect(sent(http)).toMatchObject({ revision: 3 });
		expect(c.marks()).toEqual({});
	});

	it('still saves the next piece, and lets go of the marks, when the notes can’t be read again', async () => {
		const stale = () => throwError(() => ({ error: { error: { message: 'stock_out_note_changed' } } }));
		const { c, http } = await read();
		vi.spyOn(TestBed.inject(QueryClient), 'invalidateQueries').mockRejectedValue(new Error('down'));
		http.put.mockImplementationOnce(stale);
		c.choose('sn_1', 'a~1', { check: 'good' });
		c.choose('sn_1', 'b~1', { check: 'good' });
		await settled(c);
		expect(http.put).toHaveBeenCalledTimes(2);
		expect([c.marks(), c.saving()]).toEqual([{}, false]);
	});

	it('offers the Features page while tax invoices are off only to whoever may switch them on', () => {
		expect(card().c.mayFeatures()).toBe(false);
		expect(card({ permissions: ['setting.index', 'company.edit'] }).c.mayFeatures()).toBe(true);
	});

	describe('closing a note none of whose pieces can go (OS-06)', () => {
		const nothing = note({ ready: true, nothingToInvoice: true });

		it('asks first, then closes it at the newest revision and says so', async () => {
			const { c, http, notifier } = await read({ notes: [nothing], picked: true });
			c.choose('sn_1', 'a~1', { check: 'cant_go' });
			await settled(c);
			await c.close(nothing);
			expect(http.post).toHaveBeenCalledWith(expect.stringContaining('/stock-out-notes/sn_1/close'), {
				revision: 3,
			});
			expect(notifier.showSuccess).toHaveBeenCalledWith('sn_closed_done');
			expect(c.busy()).toBeNull();
			const untouched = await read({ notes: [nothing], picked: true });
			untouched.http.post.mockReturnValue(of({ nothingToSend: true }));
			await untouched.c.close(nothing);
			expect(untouched.http.post).toHaveBeenCalledWith(expect.anything(), { revision: 2 });
			// No place can send anything: the order is cancelled from Update status.
			expect(untouched.notifier.showWarning).toHaveBeenCalledWith('sn_nothing_to_send');
			expect(untouched.notifier.showSuccess).not.toHaveBeenCalled();
		});

		it('leaves it open when the person says no, and says why when it is refused', async () => {
			const no = await read({ notes: [nothing], picked: false });
			await no.c.close(nothing);
			expect(no.http.post).not.toHaveBeenCalled();
			const refused = await read({ notes: [nothing], picked: true });
			refused.http.post.mockReturnValue(
				throwError(() => ({ error: { error: { message: 'stock_out_note_has_good_pieces' } } })) as never,
			);
			await refused.c.close(nothing);
			expect(refused.notifier.showError).toHaveBeenCalledWith('sn_problem_stock_out_note_has_good_pieces');
			// An answer with no reason in it: the plain words.
			refused.http.post.mockReturnValue(throwError(() => new Error('down')) as never);
			await refused.c.close(nothing);
			expect(refused.notifier.showError).toHaveBeenLastCalledWith('sn_failed');
			expect(refused.c.busy()).toBeNull();
		});
	});
});

describe('the "Make the tax invoice" pop-up (picture 2)', () => {
	const detail = (over: Record<string, unknown> = {}) =>
		({
			order: {
				id: 'ord_1',
				orderNumber: 'ST-2612-257560',
				buyer: { name: 'Ananya Sen', kind: 'person', customerId: 'cus_1' },
				addresses: { delivery: { fullName: 'Delivery Name' } },
				lines: [{ sku: 'TANT-MAR-01', productId: 'prd_1' }],
			},
			payments: [{ state: 'received', method: 'upi' }],
			...over,
		}) as unknown as AdminOrderDetail;
	const ALL = ['order.index', 'refund.action', 'order.create'];
	function popup(post: () => unknown = () => of({}), permissions: string[] = ALL, fresh = detail()) {
		const http = { post: vi.fn(post), get: vi.fn(() => of([] as StockOutNoteView[])) };
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		const notifier = { showError: vi.fn() };
		const navigate = vi.fn();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: HttpClient, useValue: http },
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: OrdersGateway, useValue: { detail: vi.fn(() => of(fresh)) } },
				{ provide: NotificationService, useValue: notifier },
				{ provide: Router, useValue: { navigate } },
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			],
		});
		TestBed.overrideComponent(OrderMakeInvoice, { set: { imports: [], template: '' } });
		const c = TestBed.createComponent(OrderMakeInvoice).componentInstance;
		return { c, http, modal, notifier, navigate };
	}
	const checked = note({
		ready: true,
		// Counted by the server (core `noteHeldAs`): the swapped stained piece is held as damaged too.
		preview: { ...note().preview, heldAs: { damaged: 2, missing: 2, check: 1 } },
		rows: [
			row('a~1', { check: 'good' }),
			row('b~1', { check: 'cant_go', reason: 'stained', outcome: 'swap' }),
			row('c~1', { check: 'cant_go', reason: 'damaged', outcome: 'leave_out' }),
			row('d~1', { check: 'cant_go', reason: 'missing', outcome: 'leave_out', quantity: 2 }),
			row('e~1', { check: 'cant_go', reason: 'other', outcome: 'leave_out', comment: 'Wrong colour' }),
		],
	});

	it('offers the ways back only to those who may give money back, and to a buyer with an account (OA-07, OA-08)', () => {
		const all = popup().c;
		all.start(detail(), checked);
		expect(all.choices()).toEqual(['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item']);
		// Round 4, Q1: a different item also needs Order › Create.
		const noCreate = popup(undefined, ['order.index', 'refund.action']).c;
		noCreate.start(detail(), checked);
		expect(noCreate.choices()).toEqual(['hold', 'refund_own', 'wallet', 'bank_transfer']);
		// Someone who may make the invoice and not refund: "Hold it" alone.
		const packer = popup(undefined, ['order.invoice']).c;
		packer.start(detail(), checked);
		expect(packer.choices()).toEqual(['hold']);
		// A guest has no wallet and no next order.
		const guest = popup().c;
		guest.start(detail({ order: { id: 'o', buyer: { name: 'Guest' }, lines: [] } }), checked);
		expect(guest.choices()).toEqual(['hold', 'refund_own', 'bank_transfer']);
	});

	it('shows the buyer, how they paid, the good pieces and how the rest are held', () => {
		const { c } = popup();
		// Before it starts: nothing to show, and no buyer's wallet to offer.
		expect([c.goodPieces(), c.held(), c.via(), c.first()]).toEqual([0, [], null, '']);
		expect([c.due(), c.rights().account]).toEqual([null, false]);
		c.start(detail(), checked);
		expect([c.name(), c.first(), c.via(), c.goodPieces(), c.left()]).toEqual([
			'Ananya Sen',
			'Ananya',
			'ord_via_upi',
			2,
			2100,
		]);
		expect(c.held()).toEqual([
			{ way: 'damaged', count: 2 },
			{ way: 'missing', count: 2 },
			{ way: 'check', count: 1 },
		]);
		c.start(
			detail({
				order: { id: 'o', addresses: {}, lines: [] },
				payments: [{ state: 'received', method: 'gateway', gateway: { id: 'paypal' } }],
			}),
			note({ preview: { ...checked.preview, leftINR: 0 } }),
		);
		expect([c.name(), c.via(), c.left()]).toEqual(['', 'ord_via_paypal', null]);
		c.start(
			detail({
				order: { id: 'o', addresses: { delivery: { fullName: 'Ritu Agarwal' } }, lines: [] },
				payments: [{ state: 'received', method: 'gateway', gateway: { id: 'ccavenue' } }],
			}),
			note(),
		);
		expect([c.name(), c.via()]).toEqual(['Ritu Agarwal', 'ord_via_inr_gateway']);
		c.start(detail({ payments: [] }), note({ preview: { ...checked.preview, leftINR: null } }));
		expect([c.via(), c.left()]).toEqual([null, null]);
	});

	it('names what the order still owes when no money is left over (a buyer on credit, OA-19)', () => {
		const { c } = popup();
		const owing = detail({ order: { id: 'o', lines: [], balance: { dueINR: 4200 } } });
		c.start(owing, note({ preview: { ...checked.preview, leftINR: 0 } }));
		expect([c.left(), c.due()]).toEqual([null, 4200]);
		// Money left over is said instead, and a paid order owes nothing.
		c.start(owing, checked);
		expect([c.left(), c.due()]).toEqual([2100, null]);
		c.start(detail(), note({ preview: { ...checked.preview, leftINR: 0 } }));
		expect(c.due()).toBeNull();
	});

	it('makes the invoice with what happens to money left, and only "hold" when nothing is left', async () => {
		const { c, http, modal } = popup();
		await c.make();
		expect(http.post).not.toHaveBeenCalled();
		c.start(detail(), checked);
		c.choice.set('wallet');
		await c.make();
		expect(http.post).toHaveBeenCalledWith(
			expect.stringContaining('/admin/orders/ord_1/stock-out-notes/sn_1/invoice'),
			{
				revision: 2,
				moneyLeft: 'wallet',
			},
		);
		// The page opens the chosen way for the money left at once.
		expect(modal.close).toHaveBeenCalledWith('wallet');
		c.start(detail(), note({ preview: { ...checked.preview, leftINR: null } }));
		await c.make();
		expect((http.post.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toEqual({ revision: 2, moneyLeft: 'hold' });
	});

	it('says why the invoice was refused, with the page that puts it right (OA-04)', async () => {
		for (const [error, message, link] of [
			[{ error: { error: { issues: [{ code: 'tax_invoices_off' }] } } }, 'mi_invoices_off', '/setting/features'],
			[
				{ error: { error: { issues: [{ code: 'invoice_problem:invoice_address_needed' }] } } },
				'inv_problem_invoice_address_needed()',
				null,
			],
			[
				{ error: { error: { issues: [{ code: 'invoice_problem:hsn_missing:TANT-MAR-01' }] } } },
				'inv_problem_hsn_missing(TANT-MAR-01)',
				'/product/edit/prd_1',
			],
			[
				{ error: { error: { issues: [{ code: 'invoice_problem:no_gst_registration' }] } } },
				'inv_problem_no_gst_registration()',
				'/setting/locations',
			],
			[{ error: { error: { message: 'location_out_of_scope' } } }, 'ships_from_out_of_scope', null],
			[new Error('down'), 'mi_failed', null],
		] as const) {
			const { c } = popup(() => throwError(() => error));
			c.start(detail(), checked);
			await c.make();
			expect(c.error()?.message).toBe(message);
			expect(c.error()?.fix?.link ?? null).toBe(link);
			expect(c.saving()).toBe(false);
		}
	});

	it('reads the note again when it changed meanwhile, and closes when it can no longer be invoiced (OA-05)', async () => {
		const stale = () => throwError(() => ({ error: { error: { message: 'stock_out_note_changed' } } }));
		// The fresh note is still ready: the pop-up goes on from it, at its new revision.
		const again = popup(stale);
		again.http.get.mockReturnValue(of([note({ ...checked, revision: 5 })]));
		again.c.start(detail(), checked);
		await again.c.make();
		expect(again.c.error()?.message).toBe('sn_changed');
		expect(again.c.note()?.revision).toBe(5);
		expect(again.modal.dismiss).not.toHaveBeenCalled();
		// The fresh note is already invoiced: the pop-up closes and says so.
		const gone = popup(stale);
		gone.http.get.mockReturnValue(of([note({ ...checked, status: 'invoiced' })]));
		gone.c.start(detail(), checked);
		await gone.c.make();
		expect(gone.notifier.showError).toHaveBeenCalledWith('sn_changed');
		expect(gone.modal.dismiss).toHaveBeenCalled();
		// It can't be read again: the pop-up stays and says so, and nothing is invoiced on a guess.
		const down = popup(stale);
		down.http.get.mockReturnValue(throwError(() => new Error('down')) as never);
		down.c.start(detail(), checked);
		await down.c.make();
		expect([down.http.post.mock.calls.length, down.modal.dismiss.mock.calls.length]).toEqual([1, 0]);
		expect(down.c.error()?.message).toBe('ord_changed_unread');
	});

	it('goes back to "Hold it" when the order read again no longer offers the way chosen', async () => {
		const guest = detail({ order: { id: 'ord_1', buyer: { name: 'Guest' }, lines: [] } });
		const { c, http } = popup(
			() => throwError(() => ({ error: { error: { message: 'order_changed' } } })),
			ALL,
			guest,
		);
		http.get.mockReturnValue(of([checked]));
		c.start(detail(), checked);
		c.choice.set('wallet');
		await c.make();
		expect([c.choice(), c.choices()]).toEqual(['hold', ['hold', 'refund_own', 'bank_transfer']]);
	});

	it('closes and opens the page that puts a refusal right', () => {
		const { c, modal, navigate } = popup();
		c.follow({ label: 'Features', link: '/setting/features' });
		expect(modal.dismiss).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenLastCalledWith(['/setting/features'], {});
		c.follow({ label: 'Locations', link: '/setting/locations', query: { add: '1' } });
		expect(navigate).toHaveBeenLastCalledWith(['/setting/locations'], { queryParams: { add: '1' } });
	});

	it('says so when the note could not be read again, and stays open with the choice made', async () => {
		const stale = () => throwError(() => ({ error: { error: { message: 'stock_out_note_changed' } } }));
		const { c, http, modal, notifier } = popup(stale);
		c.start(detail(), checked);
		c.choice.set('wallet');
		http.get.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.make();
		expect(c.error()).toEqual({ message: 'ord_changed_unread', fix: null });
		expect([c.choice(), c.saving(), c.note()?.revision]).toEqual(['wallet', false, 2]);
		expect([modal.dismiss.mock.calls, modal.close.mock.calls, notifier.showError.mock.calls]).toEqual([[], [], []]);
		// Read the next time: the note went into an invoice meanwhile, so there is nothing left to do here.
		http.get.mockReturnValueOnce(of([note({ ...checked, status: 'invoiced' })]));
		await c.make();
		expect(notifier.showError).toHaveBeenCalledWith('sn_changed');
		expect(modal.dismiss).toHaveBeenCalledTimes(1);
	});
});
