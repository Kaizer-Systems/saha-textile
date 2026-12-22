import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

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
			put: vi.fn(options.put ?? (() => of({}))),
		};
		const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
		const popup = { componentInstance: { start: vi.fn() }, result: Promise.resolve(options.picked) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: HttpClient, useValue: http },
				{ provide: NgbModal, useValue: { open: vi.fn(() => popup) } },
				{ provide: NotificationService, useValue: notifier },
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ['order.update'] } },
			],
		});
		TestBed.overrideComponent(OrderStockOutNotes, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(OrderStockOutNotes);
		fixture.componentRef.setInput('orderId', 'ord_1');
		fixture.detectChanges();
		return { c: fixture.componentInstance, http, notifier, popup };
	}
	const sent = (http: { put: ReturnType<typeof vi.fn> }) => http.put.mock.calls.at(-1)?.[1];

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
		expect(c.canCheck()).toBe(true);
		expect(c.pieces(note())).toBe(26);
		expect(card({ permissions: [] }).c.canCheck()).toBe(false);
	});

	it('marks a piece Good, or Can’t go starting as damaged and left out, keeping what was chosen', async () => {
		const { c, http } = card();
		const n = note();
		await c.mark(n, n.rows[0] as never, { check: 'good' });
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
		await c.mark(n, n.rows[0] as never, { check: 'cant_go' });
		expect(sent(http)).toMatchObject({ check: 'cant_go', reason: 'damaged', outcome: 'leave_out' });
		const swapped = row('a~1', { check: 'cant_go', reason: 'stained', outcome: 'swap' });
		await c.mark(n, swapped, { comment: 'Spot' });
		expect(sent(http)).toMatchObject({ reason: 'stained', outcome: 'swap', comment: 'Spot' });
		expect(c.busy()).toBeNull();
	});

	it('waits for a note before saving "Other", then saves it with the note', async () => {
		const { c, http } = card();
		const n = note();
		const piece = n.rows[0] as StockOutNoteView['rows'][number];
		await c.mark(n, piece, { check: 'cant_go', reason: 'other' });
		expect(http.put).not.toHaveBeenCalled();
		expect(c.reasonOf(piece)).toBe('other');
		await c.mark(n, piece, { check: 'cant_go', reason: 'other', comment: 'Wrong colour' });
		expect(sent(http)).toMatchObject({ reason: 'other', comment: 'Wrong colour' });
		expect(c.drafts()).toEqual({});
		expect(c.reasonOf(piece)).toBeNull();
	});

	it('adds photos from the file manager, at most six, and does nothing when none are picked', async () => {
		const picked = card({ picked: [{ assetId: 'img_2', name: 'tear.jpg' }] });
		const piece = row('a~1', { check: 'cant_go', reason: 'damaged', photoAssetIds: ['img_1'] });
		await picked.c.addPhotos(note(), piece);
		expect(picked.popup.componentInstance.start).toHaveBeenCalledWith(
			expect.objectContaining({ max: 6, already: 1 }),
		);
		expect(sent(picked.http)).toMatchObject({ photoAssetIds: ['img_1', 'img_2'] });
		const closed = card();
		closed.popup.result = Promise.reject(new Error('dismissed'));
		await closed.c.addPhotos(note(), piece);
		expect(closed.http.put).not.toHaveBeenCalled();
		const none = card({ picked: null });
		await none.c.addPhotos(note(), piece);
		expect(none.http.put).not.toHaveBeenCalled();
	});

	it('prints the note, and says why a mark or a print was refused', async () => {
		const { c } = card();
		await c.print(note());
		expect(h.opened).toHaveLength(1);
		for (const [message, key] of [
			['stock_out_note_changed', 'sn_changed'],
			['stock_out_note_closed', 'sn_changed'],
			['location_out_of_scope', 'ships_from_out_of_scope'],
			['other', 'sn_failed'],
		]) {
			const refused = card({ put: () => throwError(() => ({ error: { error: { message } } })) });
			await refused.c.mark(note(), note().rows[0] as never, { check: 'good' });
			expect(refused.notifier.showError).toHaveBeenCalledWith(key);
		}
		const broken = card();
		broken.http.get.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await broken.c.print(note());
		expect(broken.notifier.showError).toHaveBeenCalledWith('sn_failed');
	});
});

describe('the "Make the tax invoice" pop-up (picture 2)', () => {
	const detail = (over: Record<string, unknown> = {}) =>
		({
			order: {
				id: 'ord_1',
				orderNumber: 'ST-2612-257560',
				buyer: { name: 'Ananya Sen' },
				addresses: { delivery: { fullName: 'Delivery Name' } },
			},
			payments: [{ state: 'received', method: 'upi' }],
			...over,
		}) as unknown as AdminOrderDetail;
	function popup(post: () => unknown = () => of({}), permissions: string[] = ['order.create']) {
		const http = { post: vi.fn(post) };
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: HttpClient, useValue: http },
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			],
		});
		TestBed.overrideComponent(OrderMakeInvoice, { set: { imports: [], template: '' } });
		const c = TestBed.createComponent(OrderMakeInvoice).componentInstance;
		return { c, http, modal };
	}
	const checked = note({
		ready: true,
		rows: [
			row('a~1', { check: 'good' }),
			row('b~1', { check: 'cant_go', reason: 'stained', outcome: 'swap' }),
			row('c~1', { check: 'cant_go', reason: 'damaged', outcome: 'leave_out' }),
			row('d~1', { check: 'cant_go', reason: 'missing', outcome: 'leave_out', quantity: 2 }),
			row('e~1', { check: 'cant_go', reason: 'other', outcome: 'leave_out', comment: 'Wrong colour' }),
		],
	});

	it('offers "Use it for a different item" only to those who may also make orders (round 4, Q1)', () => {
		expect(popup().c.choices()).toEqual(['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item']);
		expect(popup(undefined, ['order.edit']).c.choices()).toEqual(['hold', 'refund_own', 'wallet', 'bank_transfer']);
	});

	it('shows the buyer, how they paid, the good pieces and how the rest are held', () => {
		const { c } = popup();
		// Before it starts: nothing to show.
		expect([c.goodPieces(), c.held(), c.via(), c.first()]).toEqual([0, [], 'mi_how_they_paid', '']);
		c.start(detail(), checked);
		expect([c.name(), c.first(), c.via(), c.goodPieces(), c.left()]).toEqual([
			'Ananya Sen',
			'Ananya',
			'ord_via_upi',
			2,
			2100,
		]);
		expect(c.held()).toEqual([
			// The swapped stained piece is held as damaged too.
			{ way: 'damaged', count: 2 },
			{ way: 'missing', count: 2 },
			{ way: 'check', count: 1 },
		]);
		c.start(
			detail({
				order: { id: 'o', addresses: {} },
				payments: [{ state: 'received', method: 'gateway', gateway: { id: 'paypal' } }],
			}),
			note({ preview: { ...checked.preview, leftINR: 0 } }),
		);
		expect([c.name(), c.via(), c.left()]).toEqual(['', 'ord_via_paypal', null]);
		c.start(
			detail({
				order: { id: 'o', addresses: { delivery: { fullName: 'Ritu Agarwal' } } },
				payments: [{ state: 'received', method: 'gateway', gateway: { id: 'ccavenue' } }],
			}),
			note(),
		);
		expect([c.name(), c.via()]).toEqual(['Ritu Agarwal', 'ord_via_inr_gateway']);
		c.start(detail({ payments: [] }), note({ preview: { ...checked.preview, leftINR: null } }));
		expect([c.via(), c.left()]).toEqual(['mi_how_they_paid', null]);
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

	it('says why the invoice was refused', async () => {
		for (const [error, key] of [
			[{ error: { error: { message: 'stock_out_note_changed' } } }, 'sn_changed'],
			[{ error: { error: { issues: [{ code: 'tax_invoices_off' }] } } }, 'mi_invoices_off'],
			[
				{ error: { error: { issues: [{ code: 'invoice_problem:invoice_address_needed' }] } } },
				'mi_address_needed',
			],
			[{ error: { error: { message: 'stock_out_nothing_to_invoice' } } }, 'mi_nothing'],
			[new Error('down'), 'mi_failed'],
		] as const) {
			const { c } = popup(() => throwError(() => error));
			c.start(detail(), checked);
			await c.make();
			expect(c.error()).toBe(key);
			expect(c.saving()).toBe(false);
		}
	});
});
