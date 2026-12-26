import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { EDocsGateway } from '@core/edocs/edocs.gateway';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker } from '@features/media/file-manager/fm-picker';

import { EWayBillActionsView, ewbWhen, istInstant, istLocal } from './ewb-actions';

import type { EWayBillActions } from '@saha-textile/contracts';

/** E-way bill actions brief (approved 30 Nov 2026), EW1–EW4. */

const actions = (patch: Partial<EWayBillActions> = {}): EWayBillActions =>
	({
		document: {
			id: 'edoc_1',
			// Made under the West Bengal GSTIN of the location the goods left from.
			gstin: '19AAPFS4821K1ZM',
			status: 'active',
			ewbNumber: '14102345678901',
			generatedAt: '2026-11-30T11:01:00.000Z',
			validUntil: '2026-12-03T18:29:59.000Z',
		},
		connected: false,
		partB: { open: true, why: null },
		extend: { open: false, why: 'tooEarly', from: '2026-12-03T10:29:59.000Z', until: '2026-12-04T02:29:59.000Z' },
		cancel: { open: true, why: null, until: '2026-12-01T11:01:00.000Z' },
		...patch,
	}) as EWayBillActions;

const words = {
	ewb_saved_partB: 'The vehicle is updated',
	ewb_saved_extend: 'The e-way bill is extended',
	ewb_saved_cancel: 'The e-way bill is cancelled',
	ewb_problem_refused: 'Refused: {{message}}',
	ewb_problem_edoc_unavailable: 'No answer; save it by hand.',
	ewb_problem_vehicle_needed: 'Type the vehicle number.',
	ewb_problem_check: 'Please check the details.',
	ewb_why_tooEarly: 'Extend opens eight hours before it ends.',
	ewb_ends_at: 'It ends at {{time}}.',
	ewb_hint_cancel_until: 'Cancel until {{until}}.',
	ewb_hint_cancel_gone: 'Cancel has gone.',
	ewb_hint_extend_from: 'Extend from {{from}}.',
};

function setup(
	view: EWayBillActions | null = actions(),
	inputs: { orderId?: string; transferId?: string; link?: boolean; facts?: boolean } = { orderId: 'ord_1' },
) {
	const gateway = {
		eWayBillActions: vi.fn(() => of(view)),
		updatePartB: vi.fn((_id: string, _write: object) => of(actions())),
		extendEWayBill: vi.fn((_id: string, _write: object) => of(actions())),
		cancelEWayBill: vi.fn((_id: string, _write: object) =>
			of(actions({ document: { ...actions().document, status: 'cancelled' } })),
		),
	};
	const ref = { close: vi.fn(), dismiss: vi.fn() };
	const picker = {
		componentInstance: { start: vi.fn() },
		result: Promise.resolve([{ assetId: 'ast_pdf', name: 'ewb-1410.pdf' }]) as Promise<unknown>,
	};
	const modals = { open: vi.fn((what: unknown) => (what === FmPicker ? picker : ref)) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			EWayBillActionsView,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: EDocsGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(EWayBillActionsView);
	if (inputs.orderId) fixture.componentRef.setInput('orderId', inputs.orderId);
	if (inputs.transferId) fixture.componentRef.setInput('transferId', inputs.transferId);
	if (inputs.link) fixture.componentRef.setInput('link', true);
	if (inputs.facts) fixture.componentRef.setInput('facts', true);
	return { fixture, view: fixture.componentInstance, gateway, modals, ref, picker, notifier };
}
const settle = async (fixture: ReturnType<typeof setup>['fixture']) => {
	for (let i = 0; i < 5; i++) {
		fixture.detectChanges();
		await fixture.whenStable();
		await new Promise((r) => setTimeout(r));
	}
	fixture.detectChanges();
};
const el = (fixture: ReturnType<typeof setup>['fixture'], id: string) =>
	(fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(`#${id}`);
const refused = (message: string) => ({ error: { error: { issues: [{ code: message, message }] } } });

describe('the e-way bill buttons (EW1)', () => {
	it('on 1 Dec: Update vehicle and Cancel, Extend greyed with when it opens', async () => {
		const { fixture, gateway } = setup();
		await settle(fixture);
		expect(gateway.eWayBillActions).toHaveBeenCalledWith({ orderId: 'ord_1' });
		expect([
			el(fixture, 'ewb_part_b')?.disabled,
			el(fixture, 'ewb_extend')?.disabled,
			el(fixture, 'ewb_cancel')?.disabled,
		]).toEqual([false, true, false]);
		expect(el(fixture, 'ewb_extend')?.title).toBe('Extend opens eight hours before it ends.');
		expect(el(fixture, 'ewb_hints')?.textContent).toContain('Extend from 3 Dec');
		expect(el(fixture, 'ewb_ends_soon')).toBeNull();
		expect(el(fixture, 'ewb_print')).toBeNull();
	});

	it('prints the portal’s PDF kept with the bill', async () => {
		const { fixture } = setup(actions({ pdfUrl: 'https://cdn.test/docs/ewb.pdf' }));
		await settle(fixture);
		expect(el(fixture, 'ewb_print')?.getAttribute('href')).toBe('https://cdn.test/docs/ewb.pdf');
	});

	it('ending tonight: the warning and Extend; Cancel gone after 24 hours; a transfer’s bill read by its id', async () => {
		const tonight = actions({
			extend: { open: true, why: null, from: null, until: null },
			cancel: { open: false, why: 'past24Hours', until: '2026-12-01T11:01:00.000Z' },
		});
		const { fixture, gateway } = setup(tonight, { transferId: 'tr_1' });
		await settle(fixture);
		expect(gateway.eWayBillActions).toHaveBeenCalledWith({ transferId: 'tr_1' });
		expect(el(fixture, 'ewb_ends_soon')?.textContent).toContain('It ends at 3 Dec');
		expect(el(fixture, 'ewb_cancel')).toBeNull();
		expect(el(fixture, 'ewb_hints')?.textContent).toContain('Cancel has gone.');
		// What a save changes is said in a transfer's own words; an order keeps its own.
		expect(fixture.componentInstance.words('ewb_cancel_changes')).toBe('ewb_cancel_changes_transfer');
		expect(setup(tonight).fixture.componentInstance.words('ewb_cancel_changes')).toBe('ewb_cancel_changes');
	});

	it('shows nothing for a cancelled bill, one not made, or no order at all', async () => {
		const cancelled = setup(actions({ document: { ...actions().document, status: 'cancelled' } }));
		await settle(cancelled.fixture);
		expect(el(cancelled.fixture, 'ewb_part_b')).toBeNull();
		const none = setup(null);
		await settle(none.fixture);
		expect(el(none.fixture, 'ewb_part_b')).toBeNull();
		const nowhere = setup(actions(), {});
		await settle(nowhere.fixture);
		expect(nowhere.gateway.eWayBillActions).not.toHaveBeenCalled();
	});
});

describe('a transfer’s e-way bill box (EW6)', () => {
	it('names the validity and the vehicle above the buttons, or that no validity is saved yet', async () => {
		const withVan = actions({
			document: { ...actions().document, partB: { mode: 'road', vehicleNo: 'WB26C7781' } } as never,
		});
		const { fixture } = setup(withVan, { transferId: 'tr_1', facts: true });
		await settle(fixture);
		expect(el(fixture, 'ewb_facts')?.textContent?.replace(/\s+/g, ' ').trim()).toMatch(
			/^ewb_valid_until|Valid until/,
		);
		const none = setup(actions({ document: { ...actions().document, validUntil: null } }), {
			transferId: 'tr_1',
			facts: true,
		});
		await settle(none.fixture);
		expect(el(none.fixture, 'ewb_facts')).not.toBeNull();
		const orderCard = setup();
		await settle(orderCard.fixture);
		expect(el(orderCard.fixture, 'ewb_facts')).toBeNull();
	});
});

describe('the list warning’s Extend link (EW5)', () => {
	it('shows only Extend, opening its pop-up when open, greyed with why before', async () => {
		const open = actions({ extend: { open: true, why: null, from: null, until: null } });
		const { fixture, modals } = setup(open, { orderId: 'ord_1', link: true });
		await settle(fixture);
		expect([el(fixture, 'ewb_part_b'), el(fixture, 'ewb_cancel')]).toEqual([null, null]);
		el(fixture, 'ewb_extend_link')?.click();
		expect(modals.open).toHaveBeenCalledTimes(1);
		const early = setup(actions(), { transferId: 'tr_1', link: true });
		await settle(early.fixture);
		const link = el(early.fixture, 'ewb_extend_link');
		expect([link?.classList.contains('text-muted'), link?.title]).toEqual([
			true,
			'Extend opens eight hours before it ends.',
		]);
		link?.click();
		expect(early.modals.open).not.toHaveBeenCalled();
	});
});

describe('the pop-ups (EW2–EW4)', () => {
	it('opens by hand when not connected, sent when connected, and closes without saving', async () => {
		const { fixture, view, modals, ref } = setup();
		await settle(fixture);
		view.set('remark', 'old');
		view.open({} as never, false);
		expect([view.byHand(), view.form().remark, view.problem()]).toEqual([true, '', null]);
		expect(modals.open).toHaveBeenCalledWith({}, { size: 'lg', centered: true, windowClass: 'theme-modal' });
		view.open({} as never, true);
		expect(view.byHand()).toBe(false);
		view.modal();
		expect(ref.dismiss).toHaveBeenCalled();
	});

	it('updates the vehicle by hand with what the portal shows, and tells the page', async () => {
		const { fixture, view, gateway, ref, notifier } = setup();
		await settle(fixture);
		const changed = vi.fn();
		view.changed.subscribe(changed);
		view.open({} as never, false);
		view.set('vehicleNo', ' WB02AK4410 ');
		view.set('fromPlace', ' Kharagpur ');
		view.set('validUntil', '2026-12-05T23:59');
		view.set('remark', ' Truck broke down ');
		await view.submit('partB', 'edoc_1');
		expect(gateway.updatePartB).toHaveBeenCalledWith('edoc_1', {
			mode: 'road',
			vehicleNo: 'WB02AK4410',
			byHand: true,
			remark: 'Truck broke down',
			validUntil: '2026-12-05T18:29:00.000Z',
			fromPlace: 'Kharagpur',
			fromStateCode: '19',
			reason: 'breakdown',
		});
		expect([ref.close.mock.calls.length, changed.mock.calls.length]).toEqual([1, 1]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('The vehicle is updated');
		expect(view.busy()).toBe(false);
	});

	it('starts the State where the goods left from, the bill’s own GSTIN’s, never a State of its own (MC-05)', async () => {
		// Before the bill is read, nothing is assumed.
		const early = setup();
		expect(early.view.dispatchState()).toBe('');
		// A transfer that left Agartala under the Tripura GSTIN starts its pop-ups in Tripura.
		const tripura = actions({ document: { ...actions().document, gstin: '16AAPFS4821K1ZK' } as never });
		const { fixture, view } = setup(tripura, { transferId: 'trf_1' });
		await settle(fixture);
		view.open({} as never, false);
		expect([view.form().fromStateCode, view.form().stateCode]).toEqual(['16', '16']);
		// A bill that can't be read leaves the State to be chosen.
		const none = setup(null);
		await settle(none.fixture);
		none.view.open({} as never, false);
		expect([none.view.form().fromStateCode, none.view.form().stateCode]).toEqual(['', '']);
	});

	it('extends on the move by rail, or held in a warehouse, sending only what each needs', async () => {
		const { fixture, view, gateway } = setup();
		await settle(fixture);
		view.open({} as never, true);
		view.set('mode', 'rail');
		view.set('transportDocNo', 'RR1');
		view.set('transportDocDate', '2026-12-03');
		view.set('place', 'Baleshwar');
		view.set('pin', '756001');
		view.set('remainingKm', '205');
		await view.submit('extend', 'edoc_1');
		expect(gateway.extendEWayBill).toHaveBeenLastCalledWith(
			'edoc_1',
			expect.objectContaining({
				goods: 'moving',
				mode: 'rail',
				vehicleNo: null,
				transportDocNo: 'RR1',
				remainingKm: 205,
				byHand: false,
				validUntil: undefined,
			}),
		);
		view.open({} as never, false);
		view.set('goods', 'inTransit');
		view.set('heldAt', 'road');
		view.set('transportDocNo', '');
		await view.submit('extend', 'edoc_1');
		const held = gateway.extendEWayBill.mock.calls.at(-1)?.[1] as Record<string, unknown>;
		expect([held['goods'], held['heldAt'], 'mode' in held]).toEqual(['inTransit', 'road', false]);
		// A road vehicle left empty is sent as none, for the server to name what is missing.
		view.open({} as never, true);
		view.set('mode', 'rail');
		view.set('mode', 'road');
		await view.submit('partB', 'edoc_1');
		expect(gateway.updatePartB).toHaveBeenLastCalledWith('edoc_1', expect.objectContaining({ vehicleNo: null }));
		view.set('mode', 'air');
		await view.submit('partB', 'edoc_1');
		expect(gateway.updatePartB).toHaveBeenLastCalledWith(
			'edoc_1',
			expect.objectContaining({ transportDocNo: null, transportDocDate: null }),
		);
	});

	it('keeps the portal’s PDF when saved by hand, never when sent', async () => {
		const { fixture, view, gateway, picker } = setup();
		await settle(fixture);
		view.open({} as never, false);
		await view.attachPdf();
		expect(picker.componentInstance.start).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'ewb_pdf_file', max: 1 }),
		);
		expect(view.pdf()).toEqual({ assetId: 'ast_pdf', name: 'ewb-1410.pdf' });
		view.set('validUntil', '2026-12-05T23:59');
		await view.submit('extend', 'edoc_1');
		expect(gateway.extendEWayBill).toHaveBeenLastCalledWith(
			'edoc_1',
			expect.objectContaining({ portalPdfId: 'ast_pdf' }),
		);
		view.open({} as never, false);
		expect(view.pdf()).toBeNull();
		picker.result = Promise.reject(new Error('closed'));
		await view.attachPdf();
		picker.result = Promise.resolve([]);
		await view.attachPdf();
		expect(view.pdf()).toBeNull();
		view.pdf.set({ assetId: 'ast_pdf', name: 'ewb-1410.pdf' });
		view.byHand.set(false);
		await view.submit('partB', 'edoc_1');
		expect(gateway.updatePartB.mock.calls.at(-1)?.[1]).not.toHaveProperty('portalPdfId');
	});

	it('cancels with a reason', async () => {
		const { fixture, view, gateway, notifier } = setup();
		await settle(fixture);
		view.open({} as never, false);
		view.set('cancelReason', 'dataEntryMistake');
		await view.submit('cancel', 'edoc_1');
		expect(gateway.cancelEWayBill).toHaveBeenCalledWith('edoc_1', {
			reason: 'dataEntryMistake',
			remark: '',
			byHand: true,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('The e-way bill is cancelled');
	});

	it('keeps a refusal in the pop-up in words, and turns to by hand when the system doesn’t answer', async () => {
		const { fixture, view, gateway, ref } = setup();
		await settle(fixture);
		view.open({} as never, true);
		gateway.updatePartB.mockReturnValueOnce(throwError(() => refused('ewb_refused:Vehicle number is not valid')));
		await view.submit('partB', 'edoc_1');
		expect([view.problem(), view.byHand()]).toEqual(['Refused: Vehicle number is not valid', false]);
		gateway.updatePartB.mockReturnValueOnce(throwError(() => refused('edoc_unavailable')));
		await view.submit('partB', 'edoc_1');
		expect([view.problem(), view.byHand()]).toEqual(['No answer; save it by hand.', true]);
		gateway.extendEWayBill.mockReturnValueOnce(throwError(() => refused('ewb_extend_closed:tooEarly')));
		await view.submit('extend', 'edoc_1');
		expect(view.problem()).toBe('Extend opens eight hours before it ends.');
		gateway.updatePartB.mockReturnValueOnce(throwError(() => refused('vehicle_needed')));
		await view.submit('partB', 'edoc_1');
		expect(view.problem()).toBe('Type the vehicle number.');
		gateway.updatePartB.mockReturnValueOnce(throwError(() => refused('Too small: expected string')));
		await view.submit('partB', 'edoc_1');
		expect(view.problem()).toBe('Please check the details.');
		gateway.cancelEWayBill.mockReturnValueOnce(throwError(() => new Error('offline')));
		await view.submit('cancel', 'edoc_1');
		expect(view.problem()).toBe('No answer; save it by hand.');
		expect(ref.close).not.toHaveBeenCalled();
	});
});

describe('times and the gateway', () => {
	it('writes India time the portal’s way, and reads a typed one', () => {
		expect(ewbWhen('2026-12-03T18:29:59.000Z')).toMatch(/^3 Dec(,)? 11:59 pm$/);
		expect(ewbWhen(null)).toBe('');
		expect(istInstant('2026-12-05T23:59')).toBe('2026-12-05T18:29:00.000Z');
		expect(istInstant('')).toBeUndefined();
		// A day no calendar has is no day: it never becomes 2 March.
		expect(istInstant('2026-02-30T10:00')).toBeUndefined();
		// EW6B: and back, for a date-and-time field.
		expect([istLocal('2026-12-05T18:29:00.000Z'), istLocal(null), istLocal(undefined)]).toEqual([
			'2026-12-05T23:59',
			'',
			'',
		]);
	});

	it('reads the actions by order or transfer and sends each change quietly', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(EDocsGateway);
		const http = TestBed.inject(HttpTestingController);
		const byOrder = firstValueFrom(gateway.eWayBillActions({ orderId: 'ord_1' }));
		http.expectOne(
			(r) => r.url.endsWith('/admin/edocs/e-way-bills/actions') && r.params.get('orderId') === 'ord_1',
		).flush(null);
		expect(await byOrder).toBeNull();
		void firstValueFrom(gateway.eWayBillActions({ transferId: 'tr_1' }));
		http.expectOne((r) => r.params.get('transferId') === 'tr_1').flush(null);
		for (const [send, path] of [
			[() => gateway.updatePartB('edoc 1', {}), 'part-b'],
			[() => gateway.extendEWayBill('edoc 1', {}), 'extend'],
			[() => gateway.cancelEWayBill('edoc 1', {}), 'cancel'],
		] as const) {
			void firstValueFrom(send());
			const call = http.expectOne(
				(r) => r.url.endsWith(`/admin/edocs/edoc%201/e-way-bill/${path}`) && r.method === 'POST',
			);
			expect(call.request.context.get(QUIET_ERRORS)).toBe(true);
			call.flush({});
		}
		http.verify();
	});
});
