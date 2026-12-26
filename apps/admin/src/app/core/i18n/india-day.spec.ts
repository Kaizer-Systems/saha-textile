import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { setDateLanguage } from '@core/i18n/date-language';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { ReconcilePage } from '@features/accounts/banks/reconcile-page';
import { CreditNotePage } from '@features/accounts/credit-note-page';
import { logWhen } from '@features/accounts/edit-log-rows';
import { periodRange } from '@features/accounts/edoc-list';
import { dayWords } from '@features/accounts/gov-corrections/gov-correction-words';
import { Gstr1Page } from '@features/accounts/gst/gstr1-page';
import { Gstr3bPage } from '@features/accounts/gst/gstr3b-page';
import { InvoiceViewPage } from '@features/accounts/invoice-view';
import { RefundUndoPopup } from '@features/accounts/refund-undo-popup';
import { ReturnPage } from '@features/accounts/return-page';
import { historyDay, historyShortDay, historyWhen } from '@features/accounts/voucher-history';
import { listDateFormat } from '@features/inbox/inbox-drafts';
import { pastedName } from '@features/media/file-manager/fm-upload-plan';
import { PayrollRunPage } from '@features/payroll/payroll-run-page';
import { ReturnUndoPopup } from '@features/purchasing/purchase-return/return-undo-popup';
import { SavedSignatures } from '@features/setting/document-formats/format-builder/saved-signatures';
import { DocumentLockBanner } from '@shared/components/document-lock/document-lock';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';

/**
 * The day is India's: whatever is done between midnight and 05:30 in India falls on the new day, though the clock of
 * the world (UTC) still says the day before, and a computer set to another country shows and counts India's day too.
 * Every case holds whatever zone the computer that runs it stands in. CI's computers stand in UTC; on one that stands
 * in India the cases about the computer's own clock can't fail, so run this file with `TZ=America/Los_Angeles` as well.
 */
/** 01:30 on 1 April 2027 in India: 31 March at 20:00 UTC, and at 13:00 in Los Angeles. */
const NIGHT = '2027-03-31T20:00:00.000Z';

beforeEach(() => setDateLanguage('en'));
afterEach(() => vi.useRealTimers());

describe('the period presets of the accounts lists', () => {
	const PRESETS = ['last_30_days', 'last_month', 'current_quarter', 'last_quarter', 'last_12_months'] as const;
	const on = (now: string) =>
		Object.fromEntries(
			PRESETS.map((period) => {
				const { from, to } = periodRange({ period }, new Date(now));
				return [period, `${from} to ${to}`];
			}),
		);

	it('end on 31 March until midnight in India', () => {
		expect(on('2027-03-31T18:29:59.999Z')).toEqual({
			last_30_days: '2027-03-02 to 2027-03-31',
			last_month: '2027-02-01 to 2027-02-28',
			current_quarter: '2027-01-01 to 2027-03-31',
			last_quarter: '2026-10-01 to 2026-12-31',
			last_12_months: '2026-04-01 to 2027-03-31',
		});
	});

	it('keep 1 March in the twelve months that end on 29 February', () => {
		expect(on('2028-02-29T06:30:00.000Z')).toEqual({
			last_30_days: '2028-01-31 to 2028-02-29',
			last_month: '2028-01-01 to 2028-01-31',
			current_quarter: '2028-01-01 to 2028-02-29',
			last_quarter: '2027-10-01 to 2027-12-31',
			last_12_months: '2027-03-01 to 2028-02-29',
		});
	});

	it.each(['2027-03-31T18:30:00.000Z', NIGHT, '2027-03-31T23:59:59.999Z', '2027-04-01T00:00:00.000Z'])(
		'start the new quarter and month at midnight in India (%s)',
		(now) => {
			expect(on(now)).toEqual({
				last_30_days: '2027-03-03 to 2027-04-01',
				last_month: '2027-03-01 to 2027-03-31',
				current_quarter: '2027-04-01 to 2027-04-01',
				last_quarter: '2027-01-01 to 2027-03-31',
				last_12_months: '2026-04-02 to 2027-04-01',
			});
		},
	);

	it('start the new year at midnight in India', () => {
		expect(on('2026-12-31T18:30:00.000Z')).toEqual({
			last_30_days: '2026-12-03 to 2027-01-01',
			last_month: '2026-12-01 to 2026-12-31',
			current_quarter: '2027-01-01 to 2027-01-01',
			last_quarter: '2026-10-01 to 2026-12-31',
			last_12_months: '2026-01-02 to 2027-01-01',
		});
	});
});

describe('the period picker', () => {
	const picker = () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
		TestBed.overrideComponent(PeriodPicker, { set: { imports: [], template: '' } });
		return TestBed.createComponent(PeriodPicker).componentInstance;
	};

	it('lets today in India be picked, and nothing after it', () => {
		vi.useFakeTimers({ now: new Date(NIGHT), toFake: ['Date'] });
		const { today, isDateDisabled } = picker();
		expect(today()).toMatchObject({ year: 2027, month: 4, day: 1 });
		expect(isDateDisabled({ year: 2027, month: 4, day: 1 })).toBe(false);
		expect(isDateDisabled({ year: 2027, month: 4, day: 2 })).toBe(true);
	});
});

describe('the admin’s date pipe', () => {
	it('shows a time as it is in India, and a day alone as it is', () => {
		const date = TestBed.runInInjectionContext(() => new AdminDatePipe());
		expect(date.transform(NIGHT, 'd MMM y, HH:mm')).toBe('1 Apr 2027, 01:30');
		expect(date.transform(new Date(NIGHT), 'd MMM y')).toBe('1 Apr 2027');
		expect(date.transform(Date.parse(NIGHT), 'd MMM y')).toBe('1 Apr 2027');
		expect([date.transform('2027-04-01', 'd MMM y'), date.transform('2027-04', 'MMM y')]).toEqual([
			'1 Apr 2027',
			'Apr 2027',
		]);
		expect(date.transform(NIGHT, 'd MMM y', 'UTC')).toBe('31 Mar 2027');
	});
});

describe('the days and times a screen writes', () => {
	const about = <T extends object>(page: { prototype: T }) => page.prototype;

	it('say when a return was prepared, a refund sent and a payroll locked by the day in India', () => {
		expect([
			about(Gstr1Page).day(NIGHT),
			about(Gstr3bPage).day(NIGHT),
			about(PayrollRunPage).day(NIGHT),
			about(CreditNotePage).day(NIGHT),
			dayWords(NIGHT),
		]).toEqual(Array(5).fill('1 Apr 2027'));
	});

	it('keep a day alone as it is', () => {
		expect([
			about(Gstr1Page).day('2027-04-01'),
			about(Gstr3bPage).day('2027-04-01'),
			about(PayrollRunPage).day('2027-04-01'),
			about(CreditNotePage).day('2027-04-01'),
			dayWords('2027-04-01'),
			historyDay('2027-04-01'),
		]).toEqual(Array(6).fill('1 Apr 2027'));
	});

	it('write the history, the edit log, an invoice’s times and a document’s lock in India time', () => {
		expect([historyWhen(NIGHT), historyShortDay(NIGHT), logWhen(NIGHT)]).toEqual([
			'1 Apr 2027, 01:30',
			'1 Apr',
			'1 Apr 01:30',
		]);
		expect(about(InvoiceViewPage).when(NIGHT)).toMatch(/^1 Apr 2027, 01:30/);
		expect(about(SavedSignatures).day(NIGHT)).toBe('1 April 2027');
		expect(about(DocumentLockBanner).since({ since: NIGHT, lastActiveAt: NIGHT } as never).time).toBe('01:30');
		const parcel = { timeline: [{ status: 'received', at: NIGHT }] } as never;
		expect(about(ReturnPage).reached(parcel, 'received')).toBe('1 Apr');
		expect(about(ReturnPage).reached(parcel, 'checked')).toBeNull();
	});

	it('date a bank line’s reversed entry by the day in India', () => {
		const transloco = { translate: (_key: string, values: { date: string }) => values.date };
		expect(
			about(ReconcilePage).noteText.call(
				{ transloco } as never,
				{ note: { number: 'JV/1', at: NIGHT } } as never,
			),
		).toBe('1 Apr 2027');
	});

	it('name the month a refund or a purchase return is undone in', () => {
		vi.useFakeTimers({ now: new Date('2027-03-31T18:30:00.000Z'), toFake: ['Date'] });
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: NgbActiveModal, useValue: {} },
				{ provide: ReturnsGateway, useValue: {} },
				{ provide: PurchasingGateway, useValue: {} },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		});
		TestBed.overrideComponent(RefundUndoPopup, { set: { imports: [], template: '' } });
		TestBed.overrideComponent(ReturnUndoPopup, { set: { imports: [], template: '' } });
		const refund = TestBed.createComponent(RefundUndoPopup).componentInstance;
		refund.note.set({ date: '2027-04-01' } as never);
		expect(refund.monthShown()).toBe('April 2027');
		expect(TestBed.createComponent(ReturnUndoPopup).componentInstance.monthShown()).toBe('April 2027');
	});

	it('list a mail of the same day in India by its time, and name a pasted picture by India’s clock', () => {
		const now = new Date(NIGHT);
		expect(listDateFormat('2027-03-31T18:30:00.000Z', now)).toBe('HH:mm');
		expect(listDateFormat('2027-03-31T18:29:59.000Z', now)).toBe('d MMM');
		expect(listDateFormat('2026-12-31T18:30:00.000Z', now)).toBe('d MMM');
		expect(listDateFormat('2026-12-31T18:29:59.000Z', now)).toBe('d MMM y');
		expect(pastedName('image/png', now)).toBe('pasted-image-1-apr-2027-01-30.png');
	});
});
