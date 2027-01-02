import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DELIVERY_BILL_KEYS, DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BillParcels } from './bill-parcels';
import { BillParcelsPickPopup } from './bill-parcels-pick';
import { BillParcelsUploadPopup } from './bill-parcels-upload';

import type { BillParcelRow, BillParcelsView } from '@saha-textile/contracts';

/** Split-charge brief DB1–DB2: "Parcels on this bill" under a delivery partner's posted bill. */

const row = (patch: Partial<BillParcelRow>): BillParcelRow => ({
	trackingNumber: 'X',
	amountINR: 0,
	shipmentId: null,
	orderId: null,
	parcelNumber: null,
	sentOn: null,
	chargedINR: null,
	reason: null,
	note: null,
	matchedBy: null,
	...patch,
});
const view = (patch: Partial<BillParcelsView> = {}, bill: Partial<BillParcelsView['bill']> = {}): BillParcelsView => ({
	bill: {
		id: 'eb_1',
		number: 'EB/26-27/000012',
		billNumber: 'DL/HR/2611/004417',
		billDate: '2026-11-30',
		supplierId: 'sup_dl',
		supplierName: 'Delhivery',
		taxableINR: 2_840,
		gstINR: 511.2,
		igstINR: 511.2,
		totalINR: 3_351.2,
		deliversParcels: true,
		...bill,
	},
	match: {
		id: 'bpl_1',
		expenseBillId: 'eb_1',
		supplierId: 'sup_dl',
		month: '2026-11',
		mode: 'itemised',
		source: { fileName: 'nov.csv', rowCount: 3 },
		rows: [
			row({
				trackingNumber: 'T1',
				shipmentId: 'shp_1',
				orderId: 'ord_1',
				parcelNumber: 'ST-1/P1',
				amountINR: 2_500,
			}),
			row({ trackingNumber: 'T2', reason: 'return_to_us', amountINR: 240 }),
			row({ trackingNumber: 'T3', amountINR: 100 }),
		],
		version: 4,
		updatedAt: '2026-11-30T10:00:00.000Z',
		updatedBy: null,
	},
	totals: { rows: 3, matched: 1, withReason: 1, repeated: 0, open: 1, rowsINR: 2_840, differenceINR: 0 },
	repeats: [],
	columns: null,
	...patch,
});

const words = {
	bp_none: 'none',
	bp_source: '{{partner}} {{month}} {{file}} {{count}}',
	bp_rows_on_bill: '{{count}} rows',
	bp_rows_matched: '{{matched}} matched · {{reason}} reason',
	bp_rows_repeated: ' · {{count}} charged again',
	bp_rows_open: ' · {{open}} open',
	bp_add_up_ok: '{{taxable}} + {{tax}} {{gst}} = {{total}}',
	bp_add_up_more: '{{rows}} more {{diff}} than {{taxable}}',
	bp_add_up_less: '{{rows}} less {{diff}} than {{taxable}}',
	bp_one_sum_note: 'one sum {{taxable}} {{gst}} {{month}} {{partner}}',
	bp_saved: 'saved',
	bp_problem_bill_parcels_changed: 'changed first',
	ord_action_failed: 'failed',
};

function setup(
	options: { view?: BillParcelsView | null; fails?: unknown; permissions?: string[]; result?: unknown } = {},
) {
	const next = view({}, {});
	const gateway = {
		parcels: vi.fn(() => of(options.view === undefined ? view() : options.view)),
		reason: vi.fn(() => (options.fails ? throwError(() => options.fails) : of(next))),
		mode: vi.fn(() => (options.fails ? throwError(() => options.fails) : of(next))),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const opened: Array<{ popup: unknown; started: unknown }> = [];
	const modals = {
		open: vi.fn((popup: unknown) => {
			const instance = { start: vi.fn() };
			opened.push({ popup, started: instance.start });
			return {
				componentInstance: instance,
				result:
					options.result instanceof Error ? Promise.reject(options.result) : Promise.resolve(options.result),
			};
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			BillParcels,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: DeliveryBillsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['expense_bill.create']) } },
		],
	});
	const fixture = TestBed.createComponent(BillParcels);
	fixture.componentRef.setInput('billId', 'eb_1');
	fixture.detectChanges();
	const card = fixture.componentInstance;
	const loaded = () => vi.waitFor(() => expect(card.query.isSuccess()).toBe(true));
	return { fixture, card, gateway, notifier, modals, opened, loaded, next };
}

describe('parcels on a delivery partner’s bill (DB1, DB2)', () => {
	it('shows nothing for a supplier that doesn’t deliver our parcels, and says nothing before the bill is read', async () => {
		const made = setup({ view: view({}, { deliversParcels: false }) });
		expect(made.card.repeatOf(0)).toBeNull();
		expect([made.card.view(), made.card.month(), made.card.summary(), made.card.oneSumNote()]).toEqual([
			null,
			'',
			null,
			'',
		]);
		await made.loaded();
		expect(made.card.view()).toBeNull();
		expect(made.card.lead()).toBe('none');
		await made.card.keepOneSum();
		expect(made.gateway.mode).not.toHaveBeenCalled();
	});

	it('lists the rows with their status, whose list they came from, and that they add up to the bill', async () => {
		const made = setup();
		await made.loaded();
		made.fixture.detectChanges();
		expect(made.card.rows().map((r, at) => made.card.status(r, at))).toEqual(['matched', 'reason', 'open']);
		expect(made.card.lead()).toBe('Delhivery November nov.csv 3');
		expect(made.card.summary()).toEqual({
			rows: '3 rows',
			counts: '1 matched · 1 reason · 1 open',
			sum: '₹2,840 + IGST ₹511.20 = ₹3,351.20',
			added: true,
		});
		expect(made.fixture.nativeElement.querySelectorAll('#bill_parcels tbody tr')).toHaveLength(3);
		expect(made.card.canEdit()).toBe(true);
		expect(setup({ permissions: ['accounts.index', 'accounts.edit'] }).card.canEdit()).toBe(false);
	});

	it('says by how much the rows miss the bill, and names GST rather than IGST on an in-State bill', async () => {
		const more = setup({
			view: view(
				{
					totals: {
						rows: 1,
						matched: 1,
						withReason: 0,
						repeated: 0,
						open: 0,
						rowsINR: 2_900,
						differenceINR: 60,
					},
				},
				{ igstINR: 0 },
			),
		});
		await more.loaded();
		expect(more.card.summary()).toMatchObject({
			counts: '1 matched · 0 reason',
			sum: '₹2,900 more ₹60 than ₹2,840',
			added: false,
		});
		const less = setup({
			view: view({
				totals: {
					rows: 1,
					matched: 1,
					withReason: 0,
					repeated: 0,
					open: 0,
					rowsINR: 2_800,
					differenceINR: -40,
				},
			}),
		});
		await less.loaded();
		expect(less.card.summary()?.sum).toBe('₹2,800 less ₹40 than ₹2,840');
		const inState = setup({ view: view({}, { igstINR: 0 }) });
		await inState.loaded();
		expect(inState.card.summary()?.sum).toBe('₹2,840 + GST ₹511.20 = ₹3,351.20');
	});

	it('gives a row a reason, waits for the note when it is “Other”, and clears one', async () => {
		const made = setup();
		await made.loaded();
		const [, given, open] = made.card.rows() as [BillParcelRow, BillParcelRow, BillParcelRow];
		await made.card.giveReason(open, 2, 'weight_difference');
		expect(made.gateway.reason).toHaveBeenLastCalledWith('eb_1', {
			trackingNumber: 'T3',
			reason: 'weight_difference',
			note: null,
			version: 4,
		});
		expect(made.notifier.showSuccess).toHaveBeenLastCalledWith('saved');
		await made.card.giveReason(given, 1, '');
		expect(made.gateway.reason).toHaveBeenLastCalledWith('eb_1', expect.objectContaining({ reason: null }));
		// "Other" waits for its note; an empty note saves nothing.
		const calls = made.gateway.reason.mock.calls.length;
		await made.card.giveReason(open, 2, 'other');
		expect(made.card.reasonOf(open, 2)).toBe('other');
		await made.card.saveNote(open, 2);
		expect(made.gateway.reason.mock.calls.length).toBe(calls);
		made.card.setNote(open, 2, 'Fuel surcharge');
		expect(made.card.noteOf(open, 2)).toBe('Fuel surcharge');
		await made.card.saveNote(open, 2);
		expect(made.gateway.reason).toHaveBeenLastCalledWith(
			'eb_1',
			expect.objectContaining({ reason: 'other', note: 'Fuel surcharge' }),
		);
		expect(made.card.reasonOf(open, 2)).toBe('');
		// A note already typed goes with "Other" at once.
		await made.card.giveReason(open, 2, 'other');
		expect(made.gateway.reason).toHaveBeenLastCalledWith('eb_1', expect.objectContaining({ reason: 'other' }));
		expect(made.card.noteOf(given, 1)).toBe('');
		expect(made.card.reasonOf(given, 1)).toBe('return_to_us');
	});

	it('asks why a parcel is charged for a second time, and names its row by its place in the bill', async () => {
		const again = (amountINR: number) =>
			row({ trackingNumber: 'T1', shipmentId: 'shp_1', orderId: 'ord_1', parcelNumber: 'ST-1/P1', amountINR });
		const made = setup({
			view: view({
				match: { ...view().match, rows: [again(2_500), again(340)] } as never,
				totals: { rows: 2, matched: 1, withReason: 0, repeated: 1, open: 0, rowsINR: 2_840, differenceINR: 0 },
				repeats: [{ row: 1 }] as never,
			}),
		});
		await made.loaded();
		const [first, second] = made.card.rows() as [BillParcelRow, BillParcelRow];
		expect([made.card.status(first, 0), made.card.status(second, 1)]).toEqual(['matched', 'repeated']);
		expect([made.card.takesReason(first, 0), made.card.takesReason(second, 1)]).toEqual([false, true]);
		expect(made.card.summary()?.counts).toBe('1 matched · 0 reason · 1 charged again');
		// The two rows share one tracking number, so each keeps its own note.
		made.card.setNote(second, 1, 'Weighed again');
		expect([made.card.noteOf(first, 0), made.card.noteOf(second, 1)]).toEqual(['', 'Weighed again']);
		await made.card.giveReason(second, 1, 'weight_difference');
		expect(made.gateway.reason).toHaveBeenLastCalledWith('eb_1', {
			trackingNumber: 'T1',
			row: 1,
			reason: 'weight_difference',
			note: null,
			version: 4,
		});
	});

	it('keeps the bill as one sum and goes back to matching parcels', async () => {
		const made = setup();
		await made.loaded();
		await made.card.keepOneSum();
		expect(made.gateway.mode).toHaveBeenLastCalledWith('eb_1', { mode: 'one_sum', version: 4 });
		const oneSum = setup({ view: view({ match: { ...view().match, mode: 'one_sum', rows: [] } as never }) });
		await oneSum.loaded();
		oneSum.fixture.detectChanges();
		expect([oneSum.card.oneSum(), oneSum.card.rows()]).toEqual([true, []]);
		expect(oneSum.card.oneSumNote()).toBe('one sum ₹2,840 ₹511.20 November Delhivery');
		await oneSum.card.matchInstead();
		expect(oneSum.gateway.mode).toHaveBeenLastCalledWith('eb_1', { mode: 'itemised', version: 4 });
		// Nothing linked yet: no version to send.
		const fresh = setup({ view: view({ match: null }) });
		await fresh.loaded();
		expect(fresh.card.rows()).toEqual([]);
		await fresh.card.keepOneSum();
		await fresh.card.matchInstead();
		expect(fresh.gateway.mode.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
			{ mode: 'one_sum', version: null },
			{ mode: 'itemised', version: null },
		]);
		await fresh.card.giveReason(row({ trackingNumber: 'Z' }), 0, 'return_pickup');
		expect(fresh.gateway.reason).toHaveBeenLastCalledWith('eb_1', expect.objectContaining({ version: 0 }));
	});

	it('says why a change was refused, in words when it knows the refusal', async () => {
		const known = setup({ fails: { error: { error: { message: 'bill_parcels_changed' } } } });
		await known.loaded();
		await known.card.keepOneSum();
		expect(known.notifier.showError).toHaveBeenLastCalledWith('changed first');
		const other = setup({ fails: { error: { message: 'Something broke' } } });
		await other.loaded();
		await other.card.matchInstead();
		expect(other.notifier.showError).toHaveBeenLastCalledWith('Something broke');
		// One change at a time.
		other.card.busy.set(true);
		await other.card.keepOneSum();
		expect(other.gateway.mode).toHaveBeenCalledTimes(1);
	});

	it('opens the upload and the pick popups, and keeps what they saved', async () => {
		const saved = view();
		const made = setup({ result: saved });
		await made.loaded();
		await made.card.upload();
		await made.card.pick();
		expect(made.opened.map((o) => o.popup)).toEqual([BillParcelsUploadPopup, BillParcelsPickPopup]);
		expect(made.opened[0]?.started).toHaveBeenCalledWith(made.card.view());
		expect(made.notifier.showSuccess).toHaveBeenCalledTimes(2);
		const client = TestBed.inject(QueryClient);
		expect(client.getQueryData(DELIVERY_BILL_KEYS.parcels('eb_1'))).toEqual(saved);
		// Closed without saving, or dismissed.
		for (const result of [null, new Error('dismissed')]) {
			const closed = setup({ result });
			await closed.loaded();
			await closed.card.upload();
			expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		}
		// Before the bill is read, nothing opens.
		const early = setup({ view: view({}, { deliversParcels: false }) });
		await early.card.pick();
		expect(early.modals.open).not.toHaveBeenCalled();
	});
});
