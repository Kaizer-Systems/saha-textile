import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';

import { BillParcelsPickPopup } from './bill-parcels-pick';
import { BillParcelsUploadPopup } from './bill-parcels-upload';
import { dayMonth, deliveryProblemKey } from './delivery-words';

import type { BillParcelCandidate, BillParcelsView } from '@saha-textile/contracts';

/** Split-charge brief DB1: the partner's list uploaded, and parcels picked by hand. */

const view = (match: BillParcelsView['match'] = null, columns: BillParcelsView['columns'] = null) =>
	({ bill: { id: 'eb_1' }, match, columns }) as BillParcelsView;
const linked = { version: 2 } as BillParcelsView['match'];
const file = (text: string, name = 'nov.csv') => ({ name, text: async () => text }) as unknown as File;
const candidate = (n: number, patch: Partial<BillParcelCandidate> = {}): BillParcelCandidate => ({
	shipmentId: `shp_${n}`,
	orderId: `ord_${n}`,
	parcelNumber: `ST-2611-77535${n}/P1`,
	trackingNumber: `TRK${n}`,
	courierName: n === 1 ? 'Delhivery' : 'DTDC',
	sentOn: '2026-11-28',
	chargedINR: null,
	...patch,
});

function setup<T>(type: new () => T, gateway: Record<string, unknown>) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						bank_column_n: 'Column {{n}}',
						bp_problem_bill_parcels_changed: 'changed first',
						ord_action_failed: 'failed',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: DeliveryBillsGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(type as never);
	fixture.detectChanges();
	return { popup: fixture.componentInstance as T, fixture, modal };
}

describe('uploading the partner’s list (DB1)', () => {
	it('reads the CSV, picks its columns as remembered, and sends the rows to be matched', async () => {
		const saved = view();
		const gateway = { upload: vi.fn(() => of(saved)) };
		const { popup, fixture, modal } = setup(BillParcelsUploadPopup, gateway);
		popup.start(view(linked, { supplierId: 'sup', tracking: 'AWB No', amount: 'Freight', updatedAt: '' }));
		await popup.readFile(null);
		expect(popup.table()).toEqual([]);
		await popup.readFile(file('AWB No,Freight,\n14329987650012,168,\n14329987650029,212,\n,40,'));
		fixture.detectChanges();
		expect(popup.columns()).toEqual({ tracking: 0, amount: 1 });
		expect(popup.read()).toEqual({
			rows: [
				{ trackingNumber: '14329987650012', amountINR: 168 },
				{ trackingNumber: '14329987650029', amountINR: 212 },
			],
			skipped: [4],
		});
		expect(popup.headingName(2)).toBe('Column 3');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(gateway.upload).toHaveBeenCalledWith('eb_1', {
			fileName: 'nov.csv',
			columns: { tracking: 'AWB No', amount: 'Freight' },
			rows: popup.read().rows,
			version: 2,
		});
		expect(modal.close).toHaveBeenCalledWith(saved);
	});

	it('guesses the columns of a first list, lets them be changed, and saves nothing until both are picked', async () => {
		const gateway = { upload: vi.fn(() => of(view())) };
		const { popup } = setup(BillParcelsUploadPopup, gateway);
		// Nothing to send before the bill is known.
		await popup.save();
		popup.start(view());
		await popup.readFile(file('Date,Waybill,Total\n2026-11-02,DL-1,96'));
		expect(popup.columns()).toEqual({ tracking: 1, amount: 2 });
		popup.setColumn('amount', '');
		expect([popup.names(), popup.canSave()]).toEqual([null, false]);
		await popup.save();
		expect(gateway.upload).not.toHaveBeenCalled();
		popup.setColumn('amount', '2');
		await popup.save();
		expect(gateway.upload).toHaveBeenCalledWith('eb_1', expect.objectContaining({ version: null }));
		// An empty file: no heading row, nothing read.
		await popup.readFile(file(''));
		expect([popup.heading(), popup.canSave()]).toEqual([[], false]);
	});

	it('says why the server refused the list', async () => {
		const known = setup(BillParcelsUploadPopup, {
			upload: vi.fn(() => throwError(() => ({ error: { error: { message: 'bill_parcels_changed' } } }))),
		});
		known.popup.start(view());
		await known.popup.readFile(file('AWB,Freight\nT1,10'));
		await known.popup.save();
		expect(known.popup.error()).toBe('changed first');
		expect(known.popup.busy()).toBe(false);
		const other = setup(BillParcelsUploadPopup, { upload: vi.fn(() => throwError(() => new Error('down'))) });
		other.popup.start(view());
		await other.popup.readFile(file('AWB,Freight\nT1,10'));
		await other.popup.save();
		expect(other.popup.error()).toBe('failed');
	});
});

describe('picking parcels by hand (DB1)', () => {
	it('lists parcels no bill lists yet, ticks them with their amounts, and adds them', async () => {
		const saved = view();
		const gateway = {
			candidates: vi.fn(() => of([candidate(1, { chargedINR: 100 }), candidate(2)])),
			pick: vi.fn(() => of(saved)),
		};
		const { popup, fixture, modal } = setup(BillParcelsPickPopup, gateway);
		expect(popup.shown()).toEqual([]);
		await popup.start(view(linked));
		fixture.detectChanges();
		expect(popup.shown()).toHaveLength(2);
		popup.search.set('dtdc');
		expect(popup.shown().map((c) => c.shipmentId)).toEqual(['shp_2']);
		popup.search.set('');
		const [first, second] = popup.shown() as [BillParcelCandidate, BillParcelCandidate];
		expect(popup.ready()).toBeNull();
		popup.toggle(first, true);
		popup.toggle(second, true);
		expect([popup.isPicked(first), popup.ready()]).toEqual([true, null]);
		popup.setAmount(first, 168);
		popup.setAmount(second, null);
		expect(popup.ready()).toBeNull();
		popup.setAmount(second, '-1');
		expect(popup.ready()).toBeNull();
		popup.toggle(second, false);
		fixture.detectChanges();
		expect(popup.ready()).toEqual([{ shipmentId: 'shp_1', amountINR: 168 }]);
		await popup.save();
		expect(gateway.pick).toHaveBeenCalledWith('eb_1', {
			parcels: [{ shipmentId: 'shp_1', amountINR: 168 }],
			version: 2,
		});
		expect(modal.close).toHaveBeenCalledWith(saved);
	});

	it('saves nothing without a bill, a ticked parcel or while busy, and says why a save or the list was refused', async () => {
		const failing = {
			candidates: vi.fn(() =>
				throwError(() => ({ error: { error: { message: 'bill_parcels_not_delivery_partner' } } })),
			),
			pick: vi.fn(() => throwError(() => new Error('down'))),
		};
		const { popup } = setup(BillParcelsPickPopup, failing);
		await popup.save();
		await popup.start(view());
		expect([popup.candidates(), popup.error()]).toEqual([[], 'bp_problem_bill_parcels_not_delivery_partner']);
		await popup.save();
		expect(failing.pick).not.toHaveBeenCalled();
		popup.toggle(candidate(1), true);
		popup.setAmount(candidate(1), '90');
		popup.busy.set(true);
		await popup.save();
		expect(failing.pick).not.toHaveBeenCalled();
		popup.busy.set(false);
		await popup.save();
		expect([popup.error(), popup.busy()]).toEqual(['failed', false]);
		expect(failing.pick).toHaveBeenCalledWith('eb_1', expect.objectContaining({ version: null }));
	});
});

describe('the delivery words', () => {
	it('names a refusal’s words and a day as “30 Nov”', () => {
		expect(deliveryProblemKey('bill_parcels_changed')).toBe('bp_problem_bill_parcels_changed');
		expect(deliveryProblemKey('expense_bill_not_found')).toBe('eb_problem_expense_bill_not_found');
		expect(deliveryProblemKey('something_else')).toBeNull();
		expect(dayMonth('2026-11-30')).toBe('30 Nov');
	});
});
