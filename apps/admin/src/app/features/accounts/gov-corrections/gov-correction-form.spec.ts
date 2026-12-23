import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GovCorrectionsGateway } from '@core/accounts/gov-corrections.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';

import { GovCorrectionFormPopup } from './gov-correction-form';

/** Add a correction, or change one (E7): the form popup. */

const correction = (over: Record<string, unknown> = {}) =>
	({
		id: 'gc_1',
		number: 'GC/26-27/0001',
		version: 2,
		tax: 'income_tax',
		form: 'assessment_order',
		period: { kind: 'year', year: '2023-24' },
		returnType: null,
		foundBy: 'department',
		order: { date: '2026-11-12', reference: 'DIN on file' },
		whatWasWrong: 'Cash deposits not explained',
		demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, lateFeePaise: 0, penaltyPaise: 6_000_000 },
		status: 'under_appeal',
		appeal: { filedOn: '2026-12-05', note: 'the share the law asks' },
		locationId: 'loc_far',
		...over,
	}) as never;

function setup(options: { locations?: unknown[]; fail?: string } = {}) {
	const close = vi.fn();
	const fail = () => throwError(() => ({ error: { error: { message: options.fail } } }));
	const gateway = {
		record: vi.fn(() => (options.fail ? fail() : of({ id: 'gc_new' }))),
		edit: vi.fn(() => (options.fail ? fail() : of({ id: 'gc_1' }))),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [GovCorrectionFormPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: GovCorrectionsGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: {
					list: () =>
						of(
							options.locations ?? [
								{ id: 'loc_kol', name: 'Kolkata warehouse', active: true },
								{ id: 'loc_far', name: 'Siliguri store', active: true },
								{ id: 'loc_old', name: 'Old', active: false },
							],
						),
				},
			},
		],
	});
	TestBed.overrideComponent(GovCorrectionFormPopup, { set: { template: '' } });
	const popup = TestBed.createComponent(GovCorrectionFormPopup).componentInstance;
	return { popup, gateway, close };
}

describe('the correction form', () => {
	it('opens empty on the first active location, and saves only a whole correction', async () => {
		const { popup, gateway, close } = setup();
		await popup.start();
		expect([popup.locationId(), popup.choosesLocation(), popup.isOrder(), popup.canSave()]).toEqual([
			'loc_kol',
			true,
			false,
			false,
		]);
		popup.month.set('2025-10');
		popup.whatWasWrong.set(' Output tax missed on 3 invoices ');
		popup.taxAmount.set('18,000');
		popup.interest.set('2430');
		popup.returnType.set('GSTR-1');
		expect(popup.canSave()).toBe(true);
		popup.status.set('under_appeal');
		expect(popup.canSave()).toBe(false);
		popup.status.set('correction_filed');
		await popup.save();
		expect(gateway.record).toHaveBeenCalledWith({
			tax: 'gst',
			form: 'drc03',
			period: { kind: 'month', month: '2025-10' },
			returnType: 'GSTR-1',
			foundBy: 'us',
			order: null,
			whatWasWrong: 'Output tax missed on 3 invoices',
			demand: { taxPaise: 1_800_000, interestPaise: 243_000, lateFeePaise: 0, penaltyPaise: 0 },
			status: 'correction_filed',
			appeal: null,
			locationId: 'loc_kol',
			version: null,
		});
		expect(close).toHaveBeenCalledWith({ id: 'gc_new' });
	});

	it('keeps a form the tax may use, otherwise takes the tax’s first; an order needs its date', async () => {
		const { popup } = setup({ locations: [] });
		await popup.start();
		expect([popup.locationId(), popup.choosesLocation()]).toEqual(['', false]);
		popup.setTax('income_tax');
		expect([popup.form(), popup.forms()]).toEqual([
			'revised_itr',
			['revised_itr', 'assessment_order', 'demand_order'],
		]);
		popup.form.set('assessment_order');
		popup.setTax('tds');
		expect(popup.form()).toBe('assessment_order');
		popup.periodKind.set('quarter');
		popup.year.set(' 2026-27 ');
		popup.quarter.set(2);
		expect(popup.period()).toEqual({ kind: 'quarter', year: '2026-27', quarter: 2 });
		popup.periodKind.set('year');
		expect(popup.period()).toEqual({ kind: 'year', year: '2026-27' });
		popup.whatWasWrong.set('x');
		popup.penalty.set('200');
		popup.locationId.set('loc_kol');
		expect(popup.canSave()).toBe(false);
		popup.orderDate.set('2026-11-12');
		expect(popup.canSave()).toBe(true);
		popup.year.set('FY');
		expect(popup.canSave()).toBe(false);
		popup.busy.set(true);
		popup.year.set('2026-27');
		expect(popup.canSave()).toBe(false);
	});

	it('opens a correction to change it, and saves it with the version read', async () => {
		const { popup, gateway } = setup();
		await popup.start(correction());
		expect([
			popup.tax(),
			popup.year(),
			popup.status(),
			popup.appealOn(),
			popup.taxAmount(),
			popup.lateFee(),
			popup.locationId(),
		]).toEqual(['income_tax', '2023-24', 'under_appeal', '2026-12-05', '120000', '', 'loc_far']);
		await popup.save();
		expect(gateway.edit).toHaveBeenCalledWith(
			'gc_1',
			expect.objectContaining({
				order: { date: '2026-11-12', reference: 'DIN on file' },
				appeal: { filedOn: '2026-12-05', note: 'the share the law asks' },
				version: 2,
			}),
		);
		const month = setup();
		await month.popup.start(
			correction({
				period: { kind: 'month', month: '2025-10' },
				status: 'paid',
				order: null,
				appeal: null,
				returnType: 'GSTR-1',
			}),
		);
		expect([month.popup.month(), month.popup.status(), month.popup.orderDate(), month.popup.returnType()]).toEqual([
			'2025-10',
			'open',
			'',
			'GSTR-1',
		]);
		const quarter = setup();
		await quarter.popup.start(correction({ period: { kind: 'quarter', year: '2026-27', quarter: 3 } }));
		expect(quarter.popup.quarter()).toBe(3);
	});

	it('shows a refusal in its own words, or as it came, and does nothing when not ready', async () => {
		const known = setup({ fail: 'gc_demand_empty' });
		await known.popup.start(correction());
		await known.popup.save();
		expect(known.popup.error()).toBe('en.govc_problem_gc_demand_empty');
		const other = setup({ fail: 'Something broke' });
		await other.popup.start(correction());
		await other.popup.save();
		expect(other.popup.error()).toBe('Something broke');
		const idle = setup();
		await idle.popup.start();
		await idle.popup.save();
		expect(idle.gateway.record).not.toHaveBeenCalled();
	});
});
