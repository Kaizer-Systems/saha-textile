import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';

import { BillParcelsPickPopup } from './bill-parcels-pick';
import { dayMonth, deliveryProblemKey } from './delivery-words';

import type { BillParcelCandidate, BillParcelsView } from '@saha-textile/contracts';

/** Split-charge brief DB1: parcels picked by hand. */

const view = (match: BillParcelsView['match'] = null) => ({ bill: { id: 'eb_1' }, match }) as BillParcelsView;
const linked = { version: 2 } as BillParcelsView['match'];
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

describe('picking parcels by hand (DB1)', () => {
	it('lists parcels no bill lists yet, ticks them with their amounts, and adds them', async () => {
		const gateway = {
			candidates: vi.fn(() => of([candidate(1, { chargedINR: 100 }), candidate(2)])),
			pick: vi.fn(() => of(view())),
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
		expect(modal.close).toHaveBeenCalledWith(true);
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
