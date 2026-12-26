import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { NumberingGateway } from '@core/orders/numbering.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { DocumentNumberingSettings } from './document-numbering';

/** Settings › Document numbering (numbering review, N6): formats, opening numbers and the go-live answer. */

const FORMAT = { prefix: 'TI', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' };
const stand = (type: string, over: object = {}) => ({
	type,
	gstRegistrationId: 'gst_1',
	year: '26-27',
	current: true,
	nextNumber: 'TI/26-27/000001',
	lastNumber: null,
	opening: null,
	...over,
});
const row = (type: string, over: object = {}) => ({
	type,
	example: `${type} example`,
	resetsEachYear: true,
	gst: true,
	...over,
});
const viewOf = (over: object = {}) => ({
	administrator: true,
	rows: [row('order'), row('taxInvoice'), row('journal', { gst: false }), row('asset', { resetsEachYear: false })],
	registrations: [{ id: 'gst_1', gstin: 'TEST-GSTIN-1' }],
	standings: [
		stand('taxInvoice', { opening: { lastNumber: 40, note: 'old book' } }),
		stand('taxInvoice', { year: '25-26', current: false }),
		stand('taxInvoice', { gstRegistrationId: 'gst_2' }),
		stand('journal', { gstRegistrationId: null }),
		stand('asset', { gstRegistrationId: null, year: 'all' }),
	],
	settings: {
		order: { o: 1 },
		parcel: { p: 1 },
		return: { r: 1 },
		paymentRequest: { q: 1 },
		revision: 5,
		series: { taxInvoice: FORMAT, asset: { ...FORMAT, reset: 'never' } },
	},
	...over,
});
const refusal = (code: string, params: object = {}) =>
	throwError(() => ({ error: { error: { issues: [{ code, params }] } } })) as never;

async function open(options: { view?: unknown; permissions?: string[] } = {}) {
	const gateway = {
		view: vi.fn(
			() => (options.view === null ? throwError(() => new Error('down')) : of(options.view ?? viewOf())) as never,
		),
		preview: vi.fn((_write: unknown) => of({ example: 'as typed', problems: ['too_long_for_gst'] }) as never),
		save: vi.fn((_write: unknown) => of(viewOf({ administrator: false })) as never),
		setOpeningNumber: vi.fn((_write: unknown) => of({ nextNumber: 'TI/26-27/000051' }) as never),
		confirmOpening: vi.fn((_write: unknown) => of(viewOf()) as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popup = { close: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: NumberingGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open: () => popup } },
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ['setting.edit'] } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
					selectTranslation: () => of({}),
				},
			},
		],
	});
	TestBed.overrideComponent(DocumentNumberingSettings, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(DocumentNumberingSettings);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	const c = fixture.componentInstance;
	const line = (type: string) => c.lines().find((one) => one.row.type === type)!;
	const edit = (type: string) => c.open({} as never, line(type));
	return { c, gateway, notifier, popup, settle, line, edit };
}

describe('the papers and their series', () => {
	it('say which year each count follows, and where it stands now', async () => {
		const { c } = await open();
		expect(c.lines().map((line) => [line.row.type, line.type, line.yearRule, line.stands.length])).toEqual([
			['order', null, null, 0],
			['taxInvoice', 'taxInvoice', 'gst', 2],
			['journal', 'journal', 'books', 1],
			['asset', 'asset', 'never', 1],
		]);
		expect([c.gstinOf('gst_1'), c.gstinOf('gst_9'), c.gstinOf(null)]).toEqual(['TEST-GSTIN-1', 'gst_9', null]);
	});

	it('are changed only by the Administrator role that may edit settings', async () => {
		expect((await open()).c.canEdit()).toBe(true);
		expect((await open({ permissions: [] })).c.canEdit()).toBe(false);
		expect((await open({ view: viewOf({ administrator: false }) })).c.canEdit()).toBe(false);
	});

	it('are empty until they are read, and nothing can be saved meanwhile', async () => {
		const { c, gateway } = await open({ view: null });
		expect([c.view(), c.canEdit(), c.lines(), c.stand(), c.registrationData(), c.yearData()]).toEqual([
			null,
			false,
			[],
			null,
			[],
			[],
		]);
		expect([c.gstinOf('gst_1'), c.formatChanged()]).toEqual(['gst_1', true]);
		await c.confirm('starts_at_one');
		await c.saveFormat();
		await c.saveOpening();
		c.setFormat({ digits: 5 });
		const row = { type: 'taxInvoice', example: 'x' };
		c.open({} as never, { row, type: 'taxInvoice', yearRule: 'gst', stands: [] } as never);
		expect([c.formatChanged(), c.openingYear(), c.openingRegistration(), c.openingNumber()]).toEqual([
			true,
			'',
			null,
			'',
		]);
		expect(
			[gateway.confirmOpening, gateway.save, gateway.setOpeningNumber, gateway.preview].map(
				(fn) => fn.mock.calls.length,
			),
		).toEqual([0, 0, 0, 0]);
	});
});

describe('changing a series’ format', () => {
	it('opens on what is saved, and never for a paper numbered with its order', async () => {
		const { c, edit } = await open();
		edit('order');
		expect(c.editing()).toBeNull();
		edit('taxInvoice');
		expect([c.format(), c.formatChanged(), c.example()]).toEqual([FORMAT, false, 'taxInvoice example']);
		expect([c.openingRegistration(), c.openingYear(), c.openingNumber(), c.openingNote()]).toEqual([
			'gst_1',
			'26-27',
			'40',
			'old book',
		]);
		expect(c.separatorData().map((option) => option.value)).toEqual(['/', '-']);
		expect(c.resetData().map((option) => option.label)).toEqual(['dn_reset_fy', 'dn_reset_never']);
		// A series with no format of its own saved yet keeps the one on the screen.
		edit('journal');
		expect(c.formatChanged()).toBe(true);
	});

	it('asks the server how it would print and why it can’t be saved, the last question winning', async () => {
		const { c, gateway, settle, edit } = await open();
		edit('taxInvoice');
		c.pickSeparator({ value: '-' });
		c.pickReset({ value: 'never' });
		await settle();
		expect(gateway.preview).toHaveBeenLastCalledWith({
			type: 'taxInvoice',
			format: { ...FORMAT, separator: '-', reset: 'never' },
		});
		expect([c.example(), c.problems()]).toEqual(['as typed', ['too_long_for_gst']]);
		const [slow, slower] = [new Subject<unknown>(), new Subject<unknown>()];
		gateway.preview.mockReturnValueOnce(slow as never).mockReturnValueOnce(slower as never);
		c.pickSeparator({ value: '/' });
		c.pickReset({ value: 'fy' });
		c.setFormat({ prefix: 'IN' });
		await settle();
		slow.next({ example: 'too late', problems: [] });
		slow.complete();
		slower.error(new Error('too late too'));
		await settle();
		expect(c.example()).toBe('as typed');
		gateway.preview.mockReturnValueOnce(refusal('prefix_shape'));
		c.setFormat({ prefix: '?' });
		await settle();
		expect([c.example(), c.problems()]).toEqual(['', ['prefix_shape']]);
	});

	it('saves it beside the others at the revision read, then closes', async () => {
		const { c, gateway, notifier, popup, edit } = await open();
		edit('taxInvoice');
		c.setFormat({ prefix: 'IN' });
		await c.saveFormat();
		expect(gateway.save).toHaveBeenCalledWith({
			order: { o: 1 },
			parcel: { p: 1 },
			return: { r: 1 },
			paymentRequest: { q: 1 },
			revision: 5,
			series: { taxInvoice: { ...FORMAT, prefix: 'IN' }, asset: { ...FORMAT, reset: 'never' } },
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('dn_format_saved');
		expect(popup.close).toHaveBeenCalledTimes(1);
	});

	it('keeps the pop-up open when it is refused, with the reason', async () => {
		const { c, gateway, notifier, popup, edit } = await open();
		edit('taxInvoice');
		gateway.save.mockReturnValueOnce(refusal('prefix_clash', { other: 'BOS' }));
		await c.saveFormat();
		expect(notifier.showError).toHaveBeenCalledWith('doc_numbering_err_prefix_clash(BOS)');
		expect([popup.close.mock.calls.length, c.busy()]).toEqual([0, false]);
		c.busy.set(true);
		await c.saveFormat();
		expect(gateway.save).toHaveBeenCalledTimes(1);
	});
});

describe('a series’ opening number', () => {
	it('is set for a registration and a year, over the one saved', async () => {
		const { c, gateway, notifier, edit } = await open();
		edit('taxInvoice');
		expect(c.registrationData()).toEqual([
			{ value: 'gst_1', label: 'TEST-GSTIN-1' },
			{ value: 'gst_2', label: 'gst_2' },
		]);
		expect(c.yearData().map((option) => option.label)).toEqual(['26-27', '25-26']);
		c.openingNumber.set('50');
		c.openingNote.set(' paper book ');
		await c.saveOpening();
		expect(gateway.setOpeningNumber).toHaveBeenCalledWith({
			type: 'taxInvoice',
			gstRegistrationId: 'gst_1',
			year: '26-27',
			lastNumber: 50,
			note: 'paper book',
			replaces: 40,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('dn_opening_saved(TI/26-27/000051)');
		c.pickRegistration({ value: 'gst_2' });
		expect([c.openingNumber(), c.openingNote()]).toEqual(['', '']);
		c.openingNumber.set('7');
		await c.saveOpening();
		expect(gateway.setOpeningNumber).toHaveBeenLastCalledWith(
			expect.objectContaining({ gstRegistrationId: 'gst_2', lastNumber: 7, replaces: null }),
		);
	});

	it('of a series that never starts again has one count for all years', async () => {
		const { c, edit } = await open();
		edit('asset');
		expect(c.yearData()).toEqual([{ value: 'all', label: 'dn_year_all' }]);
		expect(c.registrationData()).toEqual([]);
	});

	it('is not sent without a number, a year that counts, or while another is saved; a refusal shows what is saved', async () => {
		const { c, gateway, notifier, edit } = await open();
		edit('taxInvoice');
		c.openingNumber.set('');
		await c.saveOpening();
		c.pickYear({ value: 3 });
		c.pickRegistration({ value: null });
		c.openingNumber.set('9');
		expect(c.stand()).toBeNull();
		await c.saveOpening();
		expect(gateway.setOpeningNumber).not.toHaveBeenCalled();
		c.pickRegistration({ value: 'gst_1' });
		c.pickYear({ value: '26-27' });
		c.openingNumber.set('9');
		c.busy.set(true);
		await c.saveOpening();
		expect(gateway.setOpeningNumber).not.toHaveBeenCalled();
		c.busy.set(false);
		gateway.setOpeningNumber.mockReturnValueOnce(refusal('series_already_issued'));
		await c.saveOpening();
		expect(notifier.showError).toHaveBeenCalledWith('doc_numbering_err_series_already_issued');
		expect([c.openingNumber(), c.busy()]).toEqual(['40', false]);
	});
});

describe('the go-live question', () => {
	it('is answered once, at the revision read', async () => {
		const { c, gateway, notifier } = await open();
		await c.confirm('opening_numbers');
		expect(gateway.confirmOpening).toHaveBeenCalledWith({ answer: 'opening_numbers', revision: 5 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('dn_confirm_saved');
		gateway.confirmOpening.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.confirm('starts_at_one');
		expect(notifier.showError).toHaveBeenCalledWith('doc_numbering_err_general');
		c.busy.set(true);
		await c.confirm('starts_at_one');
		expect(gateway.confirmOpening).toHaveBeenCalledTimes(2);
	});
});
