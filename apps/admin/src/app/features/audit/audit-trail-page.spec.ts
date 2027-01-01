import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { AccessChangeReason, SignInRefusal } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { AuditGateway } from '@core/worklist/audit.gateway';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { choose, isList, optionsOf } from '@shared/ui/select/select.testing';

import { AUDIT_MODULES, AuditTrailPage, changeLine, plain, shown, splitRecord } from './audit-trail-page';

import type { AuditLogEntry } from '@saha-textile/contracts';

/**
 * Settings › Audit trail (brief 26 AU1): every action the admin keeps, reviewed by module, action, person (by name)
 * and time, a page at a time; each row opens the change in full; the Export menu writes every matching record.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry =>
	({
		id: 'au1',
		actorUserId: 'usr_1',
		targetUserId: null,
		audience: 'admin',
		action: 'payroll.rules.add',
		entityType: 'payroll_rules',
		entityId: 'v5',
		severity: 'info',
		retentionTier: 'catalog_admin',
		diffs: [
			{ field: 'pfRatePct', before: 12, after: 10 },
			{ field: 'note', before: '', after: 'CA review' },
		],
		metadata: { reason: 'New notification' },
		requestId: null,
		createdAt: '2026-11-25T06:00:00.000Z',
		...over,
	}) as AuditLogEntry;
const ENTRIES = [
	entry({ actorName: 'Asha Das' }),
	entry({
		id: 'au2',
		actorUserId: null,
		action: 'login',
		entityType: null,
		entityId: null,
		diffs: [],
		metadata: {},
	}),
	entry({
		id: 'au3',
		actorUserId: 'usr_9',
		action: 'stock.adjust',
		entityType: 'variant',
		entityId: 'var_1',
		diffs: [{ field: 'quantity', before: 4, after: 3 }],
		metadata: {},
	}),
];
const PEOPLE = [
	{ id: 'usr_1', name: 'Asha Das' },
	{ id: 'usr_9', name: 'Mitali Sen' },
];
/** Payfix (REQUEST-24): the employees and locations the trail names. */
const RECORDS = [
	{ id: 'emp_1', name: 'Ananya Chatterjee' },
	{ id: 'loc_1', name: 'Gariahat store' },
	{ id: 'loc_2', name: 'Siliguri store' },
];
/** Words the test keeps: the rest read from their codes. */
const WORDS = {
	atr_module_payroll: 'Payroll',
	atr_act_payroll_rules_add: 'New version of the payroll rules',
	atr_kind_payroll_rules: 'Payroll rules',
	atr_reason_new_device_needs_password: 'New device: it needs a password sign-in first',
};
type Query = Record<string, string | number>;

/** The trail as the API pages it: the screen's page of fifty, or the export's pages of 200. */
async function trail(
	read: ((query: Query) => { items: AuditLogEntry[]; total: number }) | null = () => ({ items: ENTRIES, total: 3 }),
	records: { id: string; name: string }[] | null = RECORDS,
) {
	TestBed.resetTestingModule();
	const views: { detectChanges: () => void }[] = [];
	const opened: unknown[] = [];
	const gateway = {
		list: vi.fn((query: Query) =>
			read === null ? NEVER : of({ ...read(query), page: query['page'], pageSize: query['pageSize'] }),
		),
		people: vi.fn(() => of(PEOPLE)),
		records: vi.fn(() => (records === null ? NEVER : of(records))),
	};
	TestBed.configureTestingModule({
		imports: [
			AuditTrailPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: AuditGateway, useValue: gateway },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>, options: unknown) => {
						opened.push(options);
						const view = content.createEmbeddedView({ $implicit: { dismiss: vi.fn() } });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'atr-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return { dismiss: vi.fn() };
					}),
				},
			},
		],
	});
	document.body.querySelectorAll('.atr-test-modal').forEach((node) => node.remove());
	TestBed.overrideComponent(AuditTrailPage, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(AuditTrailPage);
	fixture.detectChanges();
	// A trail that never arrives keeps the page from going stable: wait a turn instead.
	if (read === null) await new Promise((resolve) => setTimeout(resolve, 0));
	else await settle(fixture);
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (box: Element | null, value: string) => {
		if (isList(box)) choose(box, value);
		else {
			(box as HTMLInputElement).value = value;
			box?.dispatchEvent(new Event('input'));
		}
		await settle(fixture);
	};
	const redrawModal = () => views.at(-1)?.detectChanges();
	const picker = () => fixture.debugElement.query(By.directive(PeriodPicker)).componentInstance as PeriodPicker;
	return {
		fixture,
		page: fixture.componentInstance,
		gateway,
		opened,
		find,
		enter,
		redrawModal,
		picker,
		settle: () => settle(fixture),
	};
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const inModal = (selector: string) =>
	[...document.querySelectorAll('.atr-test-modal')].at(-1)?.querySelector(selector) as HTMLElement | null;

describe('a change as the trail shows it', () => {
	it('reads a code in plain words, and a record id as what it is about and its day or month', () => {
		expect([plain('biometric.upload'), plain('payrollRun'), plain('opening_leave.accept'), plain('x')]).toEqual([
			'Biometric upload',
			'Payroll run',
			'Opening leave accept',
			'X',
		]);
		expect([splitRecord('emp_1_2026-11-19'), splitRecord('2026-10'), splitRecord('v5')]).toEqual([
			{ of: 'emp_1', date: '2026-11-19' },
			{ of: '', date: '2026-10' },
			{ of: 'v5', date: '' },
		]);
	});

	it('shows nothing as a dash, an object as JSON, and anything else as it is', () => {
		expect([shown(undefined), shown(null), shown(''), shown({ a: 1 }), shown(12), shown(false)]).toEqual([
			'—',
			'—',
			'—',
			'{"a":1}',
			'12',
			'false',
		]);
	});

	it('says each field from and to, and the reason when one was given', () => {
		expect(changeLine(entry())).toBe('pfRatePct: 12 → 10 · note: — → CA review · "New notification"');
		expect(changeLine(entry({ metadata: { reason: 7 } }))).toBe('pfRatePct: 12 → 10 · note: — → CA review');
		expect(changeLine(entry({ diffs: [], metadata: {} }))).toBe('');
	});

	it('says why a sign-in was refused in words, in the list and the export, and quotes a reason someone typed', async () => {
		const refused = (id: string, reason: string) =>
			entry({ id, diffs: [], action: 'signin.failed', metadata: { reason } });
		const { page, fixture } = await trail(() => ({
			items: [refused('au_code', 'new_device_needs_password'), refused('au_typed', 'He forgot it')],
			total: 2,
		}));
		const said = ['New device: it needs a password sign-in first', '"He forgot it"'];
		const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(said.filter((line) => !text.includes(line))).toEqual([]);
		expect((await page.exportSource()).rows.map((row) => row.at(-1))).toEqual(said);
	});

	it.each(['en', 'bn'])('has words for every reason the API writes, in %s', (lang) => {
		const words = JSON.parse(
			readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8'),
		) as Record<string, string>;
		const reasons = [...SignInRefusal.options, ...AccessChangeReason.options];
		expect(reasons.filter((reason) => !words[`atr_reason_${reason}`])).toEqual([]);
		const written = Object.keys(words).filter((key) => key.startsWith('atr_reason_'));
		expect(written.map((key) => key.slice('atr_reason_'.length)).sort()).toEqual([...reasons].sort());
	});
});

describe('Settings › Audit trail (AU1)', () => {
	it('reads the admin’s first page of fifty, each person by name, else by id, else the system', async () => {
		const { page, gateway, find } = await trail();
		expect(gateway.list).toHaveBeenCalledWith({ page: 1, pageSize: 50, audience: 'admin' });
		expect(optionsOf(find('#au_module')).map((o) => o.value)).toEqual(['', ...AUDIT_MODULES]);
		const rows = [...(find('tbody')?.querySelectorAll('tr') ?? [])] as HTMLElement[];
		const when = shortDateTime('2026-11-25T06:00:00.000Z');
		expect(rows.map((tr) => [...tr.querySelectorAll('td')].map((td) => text(td)))).toEqual([
			[
				when,
				'Asha Das',
				'Payroll · New version of the payroll rules',
				'Payroll rules',
				'pfRatePct: 12 → 10 · note: — → CA review · "New notification"',
			],
			[when, 'wl_system', 'Login · Login', '—', '—'],
			[when, 'usr_9', 'Stock · Adjust', 'Variant', 'quantity: 4 → 3'],
		]);
		expect(ENTRIES.map((e) => page.who(e))).toEqual(['Asha Das', 'wl_system', 'usr_9']);
		// An action without a module part is its own module.
		expect([
			page.moduleOf(entry({ action: 'stock.adjust' })),
			page.moduleOf(entry({ action: 'login' })),
			page.pages(),
		]).toEqual(['stock', 'login', 1]);
	});

	it('narrows by module, action, person (picked by name) and India days, each change back to the first page', async () => {
		const { page, gateway, find, enter, picker, settle } = await trail();
		expect(optionsOf(find('#au_actor')).map((o) => [o.value, o.textContent])).toEqual([
			['', 'atr_anyone'],
			['usr_1', 'Asha Das'],
			['usr_9', 'Mitali Sen'],
		]);
		page.page.set(3);
		await enter(find('#au_module'), 'payroll');
		expect(page.page()).toBe(1);
		await enter(find('#au_action'), '  payroll.rules.add  ');
		await enter(find('#au_actor'), 'usr_1');
		// Payfix (REQUEST-24): the days come from the period picker, a range of past days shown in the admin's dates.
		expect([picker().single(), picker().future(), picker().anchorClass(), picker().label()]).toEqual([
			false,
			false,
			'form-control d-flex align-items-center justify-content-between gap-2 text-nowrap',
			'',
		]);
		expect(find('#au_dates_clear')).toBeNull();
		page.page.set(2);
		picker().picked.emit({ period: 'custom', from: '2026-11-01', to: '2026-11-26' });
		await settle();
		expect(page.page()).toBe(1);
		expect(gateway.list).toHaveBeenLastCalledWith({
			page: 1,
			pageSize: 50,
			audience: 'admin',
			module: 'payroll',
			action: 'payroll.rules.add',
			actorUserId: 'usr_1',
			from: '2026-10-31T18:30:00.000Z',
			to: '2026-11-26T18:30:00.000Z',
		});
		await enter(find('#au_action'), '   ');
		await enter(find('#au_actor'), '');
		expect(page.query()).not.toHaveProperty('action');
		expect(page.query()).not.toHaveProperty('actorUserId');
		// One day reads as that day, a range as both; the clear button forgets them, on the picker too.
		expect([page.days('2026-11-01', '2026-11-01'), page.days('2026-11-01', '2026-11-26')]).toEqual([
			shortDate('2026-11-01'),
			`${shortDate('2026-11-01')} – ${shortDate('2026-11-26')}`,
		]);
		picker().fromDate.set(picker().formatter.parse('2026-11-01') as never);
		picker().toDate.set(picker().formatter.parse('2026-11-26') as never);
		find<HTMLButtonElement>('#au_dates_clear')?.click();
		await settle();
		expect([page.from(), page.to(), picker().fromDate(), picker().toDate(), find('#au_dates_clear')]).toEqual([
			'',
			'',
			null,
			null,
			null,
		]);
		expect(page.query()).not.toHaveProperty('from');
	});

	it('names a record by who or where it is about and its day or month, never by its id (REQUEST-24)', async () => {
		const { page } = await trail();
		const at = (over: Partial<AuditLogEntry>) => page.record(entry({ metadata: {}, ...over }));
		expect([
			at({ entityType: 'attendanceDay', entityId: 'emp_1_2026-11-19' }),
			at({ entityType: 'attendanceMonth', entityId: 'loc_1_2026-12' }),
			at({ entityType: 'attendanceMonth', entityId: '2026-10' }),
			at({
				entityType: 'calendarDay',
				entityId: '2026-11-19',
				metadata: { locationIds: ['loc_1', 'loc_gone', 'loc_2', 7] },
			}),
			at({ entityType: 'attendanceDay', entityId: 'x_2026-11-19', metadata: { locationId: 'loc_2' } }),
			at({ entityType: 'payrollRun', entityId: 'pay_1', metadata: { employeeId: 'emp_1', month: '2026-11' } }),
			at({ entityType: 'payrollRun', entityId: 'pay_1', metadata: { month: 'soon', locationIds: 'loc_1' } }),
			at({ entityType: 'employee', entityId: 'emp_gone' }),
			at({ entityType: 'employee', entityId: null }),
			at({ entityType: 'attendanceDay', entityId: 'emp_gone_2026-11-19' }),
			at({ entityType: null, entityId: 'x' }),
			at({ entityType: null, entityId: null }),
		]).toEqual([
			`Ananya Chatterjee · ${shortDate('2026-11-19')}`,
			'Gariahat store · December 2026',
			'October 2026',
			`Gariahat store, Siliguri store · ${shortDate('2026-11-19')}`,
			`Siliguri store · ${shortDate('2026-11-19')}`,
			'Ananya Chatterjee · November 2026',
			'Payroll run',
			'Employee',
			'Employee',
			`Attendance day · ${shortDate('2026-11-19')}`,
			'',
			'',
		]);
		// A word kept for the kind reads in the reader's language; the action's code without its module reads plainly.
		expect(at({ entityType: 'payroll_rules', entityId: 'v5' })).toBe('Payroll rules');
		expect(page.actionName(entry({ action: 'attendance.biometric.upload' }))).toBe('Biometric upload');
		expect(page.moduleName(entry({ action: 'attendance.biometric.upload' }))).toBe('Attendance');
	});

	it('names records only once their names arrive: until then each reads as its kind', async () => {
		const { page } = await trail(undefined, null);
		expect(page.record(entry({ entityType: 'employee', entityId: 'emp_1', metadata: {} }))).toBe('Employee');
	});

	it('pages through the trail, held at either end', async () => {
		const { page, gateway, find, settle } = await trail(() => ({ items: ENTRIES, total: 120 }));
		const prev = find<HTMLButtonElement>('#au_prev') as HTMLButtonElement;
		const next = find<HTMLButtonElement>('#au_next') as HTMLButtonElement;
		expect([page.pages(), prev.disabled, next.disabled]).toEqual([3, true, false]);
		next.click();
		await settle();
		expect([page.page(), prev.disabled, gateway.list.mock.lastCall]).toEqual([
			2,
			false,
			[{ page: 2, pageSize: 50, audience: 'admin' }],
		]);
		next.click();
		await settle();
		expect([page.page(), next.disabled]).toEqual([3, true]);
		prev.click();
		await settle();
		expect(page.page()).toBe(2);
	});

	it('says so when nothing is kept, with one page, and counts one page before the trail is read', async () => {
		const { page, find } = await trail(() => ({ items: [], total: 0 }));
		expect([page.pages(), text(find('td[colspan="5"]'))]).toEqual([1, 'atr_none']);
		expect(find<HTMLButtonElement>('#au_next')?.disabled).toBe(true);
		const reading = await trail(null);
		expect(reading.page.pages()).toBe(1);
	});

	it('opens a record in full: who by name, the record, every field before and after, and what else was kept', async () => {
		const { page, opened, find, redrawModal } = await trail();
		find('#atr_row_au1')?.click();
		expect([page.open()?.id, opened]).toEqual(['au1', [{ centered: true, size: 'lg' }]]);
		expect(text(inModal('.modal-title'))).toBe(
			`New version of the payroll rules · ${shortDateTime('2026-11-25T06:00:00.000Z')}`,
		);
		expect(text(inModal('.modal-body p'))).toBe('atr_who: Asha Das · atr_record: Payroll rules');
		const rows = [...(inModal('tbody')?.querySelectorAll('tr') ?? [])].map((tr) =>
			[...tr.querySelectorAll('td')].map((td) => text(td)),
		);
		expect(rows).toEqual([
			['pfRatePct', '12', '10'],
			['note', '—', 'CA review'],
		]);
		expect(inModal('#au_metadata')?.textContent?.trim()).toBe('{"reason":"New notification"}');
		find('#atr_row_au2')?.click();
		expect(text(inModal('.modal-body p'))).toBe('atr_who: wl_system · atr_record: —');
		expect(text(inModal('td[colspan="3"]'))).toBe('atr_no_fields');
		expect(inModal('#au_metadata')?.textContent?.trim()).toBe('{}');
		// Closed underneath: the pop-up names no one.
		page.open.set(null);
		redrawModal();
		expect(text(inModal('.modal-body p'))).toBe('atr_who: · atr_record:');
		expect(text(inModal('.modal-title'))).toBe('· —');
	});

	it('exports every record the filters match, read 200 at a time, naming the module and days asked for', async () => {
		const { page, gateway } = await trail();
		const source = await page.exportSource();
		// Payfix: in the words the table shows, never the codes or ids behind them.
		expect(source).toEqual({
			fileName: 'audit-trail',
			title: 'atr_title',
			filters: [],
			header: ['when_india_time', 'atr_who', 'atr_module', 'atr_action', 'atr_record', 'atr_what'],
			rows: [
				[
					'2026-11-25 11:30:00',
					'Asha Das',
					'Payroll',
					'New version of the payroll rules',
					'Payroll rules',
					'pfRatePct: 12 → 10 · note: — → CA review · "New notification"',
				],
				['2026-11-25 11:30:00', 'wl_system', 'Login', 'Login', '', ''],
				['2026-11-25 11:30:00', 'usr_9', 'Stock', 'Adjust', 'Variant', 'quantity: 4 → 3'],
			],
			days: ['2026-11-25', '2026-11-25', '2026-11-25'],
		});
		expect(gateway.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 200, audience: 'admin' });
		page.set('module', 'payroll');
		page.set('to', '2026-11-26');
		expect((await page.exportSource()).filters).toEqual([
			{ label: 'atr_module', value: 'Payroll' },
			{ label: 'atr_when', period: { from: '', to: '2026-11-26' } },
		]);
		page.set('module', '');
		page.set('to', '');
		page.set('from', '2026-11-01');
		expect((await page.exportSource()).filters).toEqual([
			{ label: 'atr_when', period: { from: '2026-11-01', to: '' } },
		]);
	});

	it('reads page after page for the export until every matching record is in', async () => {
		const pageOf = (n: number, of: unknown) => Array.from({ length: n }, (_, i) => entry({ id: `au_${of}_${i}` }));
		const { page, gateway } = await trail((query) => ({
			items: query['pageSize'] === 200 ? pageOf(query['page'] === 3 ? 50 : 200, query['page']) : ENTRIES,
			total: 450,
		}));
		page.set('module', 'stock');
		const source = await page.exportSource();
		expect(source.rows).toHaveLength(450);
		const reads = gateway.list.mock.calls.map(([q]) => q).filter((q) => q['pageSize'] === 200);
		expect(reads).toEqual([1, 2, 3].map((n) => ({ page: n, pageSize: 200, audience: 'admin', module: 'stock' })));
	});

	it('waits out too many calls, and names the filters it began with when others are set meanwhile', async () => {
		const { page, gateway } = await trail();
		page.set('module', 'payroll');
		page.set('from', '2026-11-01');
		gateway.list.mockImplementation(
			refusedOnce(
				(query) => query['pageSize'] === 200 && query['page'] === 2,
				(query) => of({ items: [entry({ id: `au_${query['page']}` })], total: 2, page: 1, pageSize: 1 }),
				() => {
					page.set('module', 'stock');
					page.set('from', '');
					page.set('to', '2026-04-30');
				},
			),
		);
		const source = await page.exportSource();
		const reads = gateway.list.mock.calls.map(([q]) => q).filter((q) => q['pageSize'] === 200);
		expect(reads.map((q) => [q['page'], q['module'], q['to']])).toEqual([
			[1, 'payroll', undefined],
			[2, 'payroll', undefined],
			[2, 'payroll', undefined],
		]);
		expect([page.module(), page.to()]).toEqual(['stock', '2026-04-30']);
		expect(source.rows).toHaveLength(2);
		expect(source.filters).toEqual([
			{ label: 'atr_module', value: 'Payroll' },
			{ label: 'atr_when', period: { from: '2026-11-01', to: '' } },
		]);
	});

	it('writes no file when a page comes back empty, though the total says there are more', async () => {
		const { page, gateway } = await trail((query) => ({
			items:
				query['pageSize'] === 200
					? query['page'] === 1
						? Array.from({ length: 200 }, (_, i) => entry({ id: `au_${i}` }))
						: []
					: ENTRIES,
			total: 1_000,
		}));
		await expect(page.exportSource()).rejects.toThrow('list_changed');
		const reads = gateway.list.mock.calls.map(([q]) => q).filter((q) => q['pageSize'] === 200);
		expect(reads.map((q) => q['page'])).toEqual([1, 2, 1, 2, 1, 2]);
	});
});
