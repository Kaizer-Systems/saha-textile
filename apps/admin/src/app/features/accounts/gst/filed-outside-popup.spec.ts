import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, type NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { FiledOutsidePopup, openFiledOutside } from './filed-outside-popup';

import type { GstFiledFigures, GstReturnDraft, GstTaxHeads } from '@saha-textile/contracts';

/** A return filed outside the app: its figures typed from it, in paise when they are sent. */

const heads = (igst = 0, cgst = 0, sgst = 0): GstTaxHeads => ({ igst, cgst, sgst });
const draft = (returnType: GstFiledFigures['returnType'], filedOutside: GstFiledFigures | null = null) =>
	({ returnType, gstRegistrationId: 'r1', month: '2026-10', filedOutside }) as unknown as GstReturnDraft;

function mount(filedOutside: ReturnType<typeof vi.fn> = vi.fn(() => of({}))) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const queries = new QueryClient();
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	TestBed.configureTestingModule({
		imports: [
			FiledOutsidePopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			{ provide: GstReturnsGateway, useValue: { filedOutside } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbActiveModal, useValue: active },
		],
	});
	const fixture = TestBed.createComponent(FiledOutsidePopup);
	fixture.detectChanges();
	const box = (id: string) => fixture.nativeElement.querySelector(`#gst_outside_${id}`) as HTMLInputElement | null;
	const type = (id: string, value: string) => {
		const input = box(id);
		if (!input) throw new Error(`no box ${id}`);
		input.value = value;
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	};
	const show = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	return { fixture, popup: fixture.componentInstance, notifier, active, invalidate, filedOutside, box, type, show };
}
const saveButton = (fixture: { nativeElement: HTMLElement }) =>
	fixture.nativeElement.querySelector('#gst_outside_save') as HTMLButtonElement;

describe('a return filed outside the app', () => {
	it('opens large, on the return asked for', () => {
		const start = vi.fn();
		const open = vi.fn(() => ({ componentInstance: { start } }));
		const about = draft('GSTR-1');
		openFiledOutside({ open } as unknown as NgbModal, about, 'October 2026');
		expect(open).toHaveBeenCalledWith(FiledOutsidePopup, { centered: true, size: 'lg', scrollable: true });
		expect(start).toHaveBeenCalledWith(about, 'October 2026');
	});

	it('shows and sends nothing before it is told which return', async () => {
		const { popup, box, filedOutside } = mount();
		expect(box('value')).toBeNull();
		await popup.save();
		expect(filedOutside).not.toHaveBeenCalled();
	});

	it('sends a GSTR-1 in paise with a total below nil, closes with its answer, and only then says it is saved', async () => {
		const { fixture, popup, type, show, filedOutside, active, notifier, invalidate } = mount();
		popup.start(draft('GSTR-1'), 'October 2026');
		await show();
		type('value', '−1,500');
		type('tax_igst', '-75.50');
		expect(saveButton(fixture).disabled).toBe(false);
		saveButton(fixture).click();
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('gst_outside_saved'));
		expect(filedOutside).toHaveBeenCalledWith({
			gstRegistrationId: 'r1',
			month: '2026-10',
			filed: { returnType: 'GSTR-1', taxable: -150_000, tax: heads(-7_550) },
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['gst-returns'] });
		expect(active.close).toHaveBeenCalledWith(true);
		// A success message dismisses every open pop-up: the page hears the answer only when this one is closed before it.
		expect(active.close.mock.invocationCallOrder[0]).toBeLessThan(
			notifier.showSuccess.mock.invocationCallOrder[0] ?? 0,
		);
		expect(popup.busy()).toBe(false);
	});

	it('opens a GSTR-3B on what was recorded, sends all its tables, and takes nothing below nil', async () => {
		const { fixture, popup, box, type, show, filedOutside } = mount();
		const filed: GstFiledFigures = {
			returnType: 'GSTR-3B',
			taxable: 100_000,
			outputTax: heads(0, 2_500, 2_500),
			reverseCharge: heads(),
			credit: heads(1_050),
			reversedForGood: heads(),
			reversedMayReturn: heads(),
			reclaimed: heads(),
			interest: heads(),
			cash: heads(0, 1_975, 1_975),
			carried: heads(),
		};
		popup.start(draft('GSTR-3B', filed), 'October 2026');
		await show();
		expect([box('value')?.value, box('outputTax_cgst')?.value, box('credit_igst')?.value]).toEqual([
			'1000',
			'25',
			'10.5',
		]);
		expect(box('carried_igst')?.value).toBe('');
		type('credit_igst', '-1');
		expect(saveButton(fixture).disabled).toBe(true);
		type('credit_igst', '10.5');
		expect(saveButton(fixture).disabled).toBe(false);
		await popup.save();
		expect(filedOutside).toHaveBeenCalledWith({ gstRegistrationId: 'r1', month: '2026-10', filed });
	});

	it('takes a CMP-08 as turnover and tax by its two heads, and an emptied box as nil', async () => {
		const { popup, box, show, filedOutside } = mount();
		const filed: GstFiledFigures = {
			returnType: 'CMP-08',
			turnover: 5_00_000,
			cgst: 2_500,
			sgst: 2_500,
			reverseCharge: heads(300),
		};
		popup.start(draft('CMP-08', filed), 'July to September 2026');
		await show();
		expect([
			box('value')?.value,
			box('tax_cgst')?.value,
			box('tax_igst'),
			box('reverseCharge_igst')?.value,
		]).toEqual(['5000', '25', null, '3']);
		popup.typeFigure('reverseCharge.igst', null);
		await popup.save();
		expect(filedOutside).toHaveBeenCalledWith({
			gstRegistrationId: 'r1',
			month: '2026-10',
			filed: { ...filed, reverseCharge: heads() },
		});
	});

	it('stays open with the reason when the figures are refused', async () => {
		const { popup, notifier, active } = mount(vi.fn(() => throwError(() => ({ error: { message: 'arn_shape' } }))));
		popup.start(draft('GSTR-1'), 'October 2026');
		await popup.save();
		expect(notifier.showError).toHaveBeenCalledWith('gst_problem_arn_shape');
		expect(active.close).not.toHaveBeenCalled();
		expect(popup.busy()).toBe(false);
	});

	it('closes on its buttons without saving', async () => {
		const { fixture, popup, active, show } = mount();
		popup.start(draft('GSTR-1'), 'October 2026');
		await show();
		(fixture.nativeElement.querySelector('.btn-close') as HTMLButtonElement).click();
		(fixture.nativeElement.querySelector('.modal-footer .btn-outline') as HTMLButtonElement).click();
		expect(active.dismiss).toHaveBeenCalledTimes(2);
	});
});
