import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';
import { choose as chooseIn, chosenIn, optionsOf } from '@shared/ui/select/select.testing';

import { AttendancePage, fileBase64 } from './attendance-page';
import { AttendancePenalties } from './attendance-penalties';

import type { AttendanceMonthGrid, BiometricPreview, BiometricUploadWrite } from '@saha-textile/contracts';

/**
 * A month marked from the store's biometric machine report (brief 26 B1): the report read on the server, its
 * headings matched once to Machine ID, Day, In and Out, a preview of each person's days and problems, and nothing
 * marked until Confirm.
 */

const WORDS = {
	att_bio_title: 'Biometric report for {{store}}, {{month}}',
	att_bio_confirm: 'Mark {{count}} days',
	att_bio_done: 'Marked {{count}} days',
	att_bio_outside: '{{count}} rows outside {{month}}',
	att_bio_problem_no_in: 'No in punch on {{day}}',
	att_bio_problem_hand_kept: 'Marked by hand on {{day}}, kept',
	payroll_problem_biometric_column_missing: 'The report has no {{column}} column',
	payroll_problem_failed: 'Could not read the report{{column}}',
};
const HEADINGS = ['Emp No', 'Date', 'In', 'Out', 'Dept'];
const COLUMNS = { machineId: 'Emp No', day: 'Date', firstIn: 'In', lastOut: 'Out', dateOrder: 'dmy' as const };
const preview = (over: Partial<BiometricPreview> = {}): BiometricPreview => ({
	headings: HEADINGS,
	columns: null,
	people: [],
	unknown: [],
	outsideMonth: 0,
	toMark: 0,
	marked: 0,
	...over,
});
const READ = preview({
	columns: COLUMNS,
	people: [
		{
			employeeId: 'e1',
			name: 'Asha Das',
			machineId: '0042',
			days: 22,
			late: 3,
			problems: [
				{ day: '2026-11-04', kind: 'no_in' },
				{ day: '2026-11-11', kind: 'hand_kept' },
			],
		},
		{ employeeId: 'e2', name: 'Rafiq Ali', machineId: '0043', days: 20, late: 0, problems: [] },
	],
	unknown: [{ machineId: '0099', days: 4 }],
	outsideMonth: 3,
	toMark: 42,
	marked: 42,
});
const grid = (month: string, locationId: string, lockedAt: string | null) =>
	({
		month,
		locationId,
		people: [],
		offDays: [],
		holidays: [],
		leaveTypes: [],
		closures: [],
		extraDays: [],
		lockedAt,
		lockBlockers: [],
	}) as unknown as AttendanceMonthGrid;

afterEach(() => vi.unstubAllGlobals());

interface Options {
	permissions?: string[];
	stores?: { id: string; name: string }[];
	locked?: boolean;
	biometric?: (write: BiometricUploadWrite) => unknown;
}

async function biometric(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.bio-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const views: EmbeddedViewRef<unknown>[] = [];
	const refs: { close: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> }[] = [];
	const gateway = {
		stores: vi.fn(() => of(options.stores ?? [{ id: 'loc_b', name: 'Barasat' }])),
		grid: vi.fn((month: string, locationId: string) =>
			of(grid(month, locationId, options.locked ? '2026-12-01T00:00:00.000Z' : null)),
		),
		biometric: vi.fn(options.biometric ?? ((_write: BiometricUploadWrite) => of(preview()))),
	};
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	TestBed.configureTestingModule({
		imports: [
			AttendancePage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['attendance.index', 'attendance.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						refs.push(ref);
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'bio-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(AttendancePage, {
		remove: { imports: [ExportMenu, AttendancePenalties, AdvancedDropdown] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(AttendancePage);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
			views.at(-1)?.detectChanges();
		}
	};
	fixture.detectChanges();
	await settle();
	const page = fixture.componentInstance;
	const modal = <T extends HTMLElement>(selector: string) =>
		[...document.querySelectorAll('.bio-test-modal')].at(-1)?.querySelector(selector) as T | null;
	const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
	const open = async () => {
		const button = fixture.nativeElement.querySelector('#att_bio_open') as HTMLButtonElement;
		// The button waits for the store and its month to load; on a busy machine that takes more than a few ticks,
		// and a click on a disabled button opens nothing.
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(button.disabled).toBe(false);
		});
		button.click();
		await settle();
	};
	const choose = async (files: File[]) => {
		const input = modal<HTMLInputElement>('#att_bio_file') as HTMLInputElement;
		Object.defineProperty(input, 'files', { value: files, configurable: true });
		input.dispatchEvent(new Event('change'));
		await vi.waitFor(() => expect(page.busy()).toBe(false));
		await settle();
	};
	const pick = async (selector: string, value: string) => {
		const select = modal(selector) as HTMLElement;
		chooseIn(select, value);
		await settle();
	};
	const report = () => new File(['Emp No,Date,In,Out\n0042,02/11/2026,10:02,19:31\n'], 'november.csv');
	return { fixture, page, gateway, notifier, invalidate, refs, modal, text, open, choose, pick, settle, report };
}

describe('a picked file as base64 (B1)', () => {
	it('reads the file’s bytes without the data: prefix', async () => {
		expect(await fileBase64(new Blob(['hello'], { type: 'text/csv' }))).toBe('aGVsbG8=');
	});

	it('fails with the reader’s error', async () => {
		const failed = new Error('unreadable');
		vi.stubGlobal(
			'FileReader',
			class {
				error = failed;
				onerror: (() => void) | null = null;
				readAsDataURL() {
					this.onerror?.();
				}
			},
		);
		await expect(fileBase64(new Blob(['x']))).rejects.toBe(failed);
	});
});

/**
 * Each test builds the whole attendance page (the first builds it four times), so on a busy machine one can pass Vitest's
 * 5 s. A test cut off at 5 s keeps running and resets the test bed under the next one, which then finds nothing open.
 */
describe('Upload from the biometric machine (B1)', { timeout: 20_000 }, () => {
	it('is offered to someone who may edit attendance, for a store chosen, while the month is open', async () => {
		const { fixture } = await biometric();
		const button = fixture.nativeElement.querySelector('#att_bio_open') as HTMLButtonElement;
		// K2 A: the fingerprint alone on the title row, named on hover.
		expect([button.disabled, button.textContent?.trim(), button.title]).toEqual([false, '', 'att_bio_open']);
		const noStore = await biometric({ stores: [] });
		expect((noStore.fixture.nativeElement.querySelector('#att_bio_open') as HTMLButtonElement).disabled).toBe(true);
		for (const other of [{ permissions: ['attendance.index'] }, { locked: true }]) {
			const { fixture: hidden } = await biometric(other);
			expect(hidden.nativeElement.querySelector('#att_bio_open')).toBeNull();
		}
	});

	it('opens empty, asks for the report, and marks nothing before it is read', async () => {
		const { page, modal, text, open } = await biometric();
		await open();
		expect(page.bio()).toEqual({ fileName: '', fileBase64: '', columns: null, replaceHand: false, preview: null });
		// The month is named in words ("November 2026"), as the brief's pop-up draws it.
		expect(text(modal('h5'))).toBe(`Biometric report for Barasat, ${page.monthText(page.month())}`);
		expect(page.monthText('2026-11')).toBe('November 2026');
		expect(modal<HTMLInputElement>('#att_bio_file')?.accept).toBe('.xlsx,.csv');
		const confirm = modal<HTMLButtonElement>('#att_bio_confirm') as HTMLButtonElement;
		expect([confirm.disabled, text(confirm), modal('#att_bio_people'), text(modal('small.help-text'))]).toEqual([
			true,
			'Mark 0 days',
			null,
			'att_bio_help',
		]);
	});

	it('reads the report picked and asks to match its headings, the first time at this store', async () => {
		const { page, gateway, modal, text, open, choose, report } = await biometric();
		await open();
		await choose([]);
		expect(gateway.biometric).not.toHaveBeenCalled();
		await choose([report()]);
		expect(gateway.biometric.mock.calls).toEqual([
			[
				{
					locationId: 'loc_b',
					month: page.month(),
					fileName: 'november.csv',
					fileBase64: await fileBase64(report()),
					columns: null,
					replaceHand: false,
					confirm: false,
				},
			],
		]);
		expect(text(modal('.alert-info'))).toBe('att_bio_match_first');
		expect(optionsOf(modal('#att_bio_col_machineId')).map((o) => o.value)).toEqual(['', ...HEADINGS]);
		expect([chosenIn(modal('#att_bio_order')), modal<HTMLButtonElement>('#att_bio_read')?.disabled]).toEqual([
			'dmy',
			true,
		]);
	});

	it('matches the four columns and the date order, then reads the report with them', async () => {
		const { page, gateway, modal, open, choose, pick, report } = await biometric();
		await open();
		await choose([report()]);
		await pick('#att_bio_col_machineId', 'Emp No');
		expect(page.bio()?.columns).toEqual({
			machineId: 'Emp No',
			day: '',
			firstIn: '',
			lastOut: '',
			dateOrder: 'dmy',
		});
		await pick('#att_bio_col_day', 'Date');
		await pick('#att_bio_col_firstIn', 'In');
		expect(page.columnsReady()).toBe(false);
		await pick('#att_bio_col_lastOut', 'Out');
		await pick('#att_bio_order', 'ymd');
		expect([page.columnsReady(), modal<HTMLButtonElement>('#att_bio_read')?.disabled]).toEqual([true, false]);
		modal<HTMLButtonElement>('#att_bio_read')?.click();
		await vi.waitFor(() => expect(gateway.biometric).toHaveBeenCalledTimes(2));
		expect(gateway.biometric.mock.lastCall?.[0]).toMatchObject({ columns: { ...COLUMNS, dateOrder: 'ymd' } });
	});

	it('previews each person’s days, late days and problems, machine IDs nobody has, and rows outside the month', async () => {
		const { page, modal, text, open, choose, report } = await biometric({ biometric: () => of(READ) });
		await open();
		await choose([report()]);
		// The store's saved columns came back with the report: they are kept.
		expect([page.bio()?.columns, page.columnsReady(), modal('.alert-info')]).toEqual([COLUMNS, true, null]);
		const rows = [...(modal('#att_bio_people')?.querySelectorAll('tbody tr') ?? [])].map((row) =>
			[...row.querySelectorAll('td')].map((td) => text(td)),
		);
		expect(rows).toEqual([
			['Asha Das (ID 0042)', '22', '3', 'No in punch on 2026-11-04 Marked by hand on 2026-11-11, kept'],
			['Rafiq Ali (ID 0043)', '20', '0', '—'],
			['ID 0099', '4', '', 'att_bio_unknown'],
		]);
		expect(text([...document.querySelectorAll('.bio-test-modal small.help-text')][0])).toBe(
			`3 rows outside ${page.month()}`,
		);
		expect([chosenIn(modal('#att_bio_hand')), text(modal('#att_bio_confirm'))]).toEqual(['keep', 'Mark 42 days']);
	});

	it('says nothing of rows outside the month when there are none', async () => {
		const { modal, text, open, choose, report } = await biometric({
			biometric: () => of({ ...READ, outsideMonth: 0 }),
		});
		await open();
		await choose([report()]);
		expect([...document.querySelectorAll('.bio-test-modal small.help-text')].map((s) => text(s))).toEqual([
			'att_bio_help',
		]);
		expect(modal('#att_bio_people')).not.toBeNull();
	});

	it('reads the report again to replace days marked by hand, sending the matched columns', async () => {
		const { page, gateway, modal, open, choose, pick, report } = await biometric({ biometric: () => of(READ) });
		await open();
		await choose([report()]);
		await pick('#att_bio_hand', 'replace');
		await vi.waitFor(() => expect(gateway.biometric).toHaveBeenCalledTimes(2));
		expect([page.bio()?.replaceHand, chosenIn(modal('#att_bio_hand'))]).toEqual([true, 'replace']);
		expect(gateway.biometric.mock.lastCall?.[0]).toMatchObject({
			replaceHand: true,
			columns: COLUMNS,
			confirm: false,
		});
	});

	it('marks the days on Confirm, says how many, and reads the month again', async () => {
		const { page, gateway, notifier, invalidate, refs, modal, open, choose, settle, report } = await biometric({
			biometric: () => of(READ),
		});
		await open();
		await choose([report()]);
		invalidate.mockClear();
		modal<HTMLButtonElement>('#att_bio_confirm')?.click();
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('Marked 42 days'));
		await settle();
		expect(gateway.biometric.mock.lastCall?.[0]).toMatchObject({ confirm: true });
		expect([refs.at(-1)?.close.mock.calls.length, page.busy()]).toEqual([1, false]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ATTENDANCE_KEYS.all });
	});

	it('holds the buttons while the report is read', async () => {
		const reading = new Subject<BiometricPreview>();
		const { page, modal, open, settle, report } = await biometric({ biometric: () => reading });
		await open();
		const input = modal<HTMLInputElement>('#att_bio_file') as HTMLInputElement;
		Object.defineProperty(input, 'files', { value: [report()] });
		input.dispatchEvent(new Event('change'));
		await vi.waitFor(() => expect(page.busy()).toBe(true));
		await settle();
		expect(modal<HTMLButtonElement>('#att_bio_confirm')?.disabled).toBe(true);
		reading.next(READ);
		reading.complete();
		await vi.waitFor(() => expect(page.busy()).toBe(false));
	});

	it('names the missing column when the report lacks one, and says it failed otherwise', async () => {
		const answers = [
			throwError(() => ({ error: { message: 'biometric_column_missing:Emp No' } })),
			throwError(() => new Error('offline')),
		];
		const { page, notifier, open, choose, report } = await biometric({ biometric: () => answers.shift() });
		await open();
		await choose([report()]);
		await page.readReport(false);
		expect(notifier.showError.mock.calls).toEqual([
			['The report has no Emp No column'],
			['Could not read the report'],
		]);
		expect([page.bio()?.preview, page.busy()]).toEqual([null, false]);
	});

	it('refuses a report too big to send, reading nothing', async () => {
		const { page, gateway, notifier, open } = await biometric();
		await open();
		await page.pickReport(new File([new Uint8Array(743_000)], 'year.xlsx'));
		expect([notifier.showError.mock.calls, gateway.biometric.mock.calls, page.bio()?.fileName]).toEqual([
			[['att_bio_too_big']],
			[],
			'',
		]);
	});

	it('changes nothing and reads nothing before the pop-up is opened', async () => {
		const { page, gateway, report } = await biometric();
		await page.pickReport(report());
		page.setColumn('day', 'Date');
		page.setReplaceHand(true);
		await page.readReport(true);
		expect([page.bio(), page.columnsReady(), gateway.biometric.mock.calls]).toEqual([null, false, []]);
	});

	it('keeps the pop-up closed when it was closed while the report was read', async () => {
		const reading = new Subject<BiometricPreview>();
		const { page, open } = await biometric({ biometric: () => reading });
		await open();
		page.bio.update((b) => (b ? { ...b, fileName: 'november.csv', fileBase64: 'eA==' } : b));
		const read = page.readReport(false);
		page.bio.set(null);
		reading.next(READ);
		reading.complete();
		await read;
		expect(page.bio()).toBeNull();
	});
});
