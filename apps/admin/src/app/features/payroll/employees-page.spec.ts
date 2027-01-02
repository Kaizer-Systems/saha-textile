import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { choose, isList } from '@shared/ui/select/select.testing';

import { EmployeesPage, STRUCTURE_HEADS, employeeWrite, structureCheck } from './employees-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';

import type { EmployeeDayRules } from '@saha-textile/contracts';

/** Employees (accounts brief S3, S4): statutory details, salary structure and the half-the-pay wage rule. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refusal = (code: string) => ({ error: { message: code } });
const structure = (basic: number, da = 0, hra = 0, special = 0, conveyance = 0, other = 0) => ({
	basic,
	da,
	hra,
	special,
	conveyance,
	other,
});

const at = '2026-04-01T00:00:00.000Z';
const employee = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	name: 'Asha Das',
	code: 'E-001',
	userId: null,
	locationId: 'l1',
	joinedOn: '2025-06-01',
	leftOn: null,
	pan: 'ABCDE1234F',
	aadhaar: 'XXXX XXXX 1234',
	uan: '100200300400',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: '1990-05-01',
	taxDeclarations: [],
	bankAccount: 'XXXXXX7788',
	ifsc: 'HDFC0001234',
	pfOn: true,
	esiOn: false,
	structure: structure(16_000, 0, 6_400, 9_600),
	advanceDueINR: 5_000,
	advancePerMonthINR: 1_000,
	masked: true,
	createdAt: at,
	updatedAt: at,
	version: 3,
	...over,
});
const EMPLOYEES = [
	employee('e1'),
	employee('e2', { name: 'Rafiq Ali', code: '', pan: '', uan: '', leftOn: '2026-09-30', locationId: 'gone' }),
];
const LOCATIONS = [
	{ id: 'l0', name: 'Old shop', active: false },
	{ id: 'l1', name: 'Barasat', active: true },
];

interface Opened {
	close: ReturnType<typeof vi.fn>;
	dismiss: ReturnType<typeof vi.fn>;
	view: EmbeddedViewRef<unknown>;
}

function mount(
	gateway: Record<string, unknown> = {},
	options: { permissions?: string[]; locations?: unknown[]; ages?: Partial<EmployeeDayRules> } = {},
) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.emp-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const opened: Opened[] = [];
	const days = dayLimits('2026-12-01', {}, options.ages);
	const calls = {
		employees: vi.fn(() => of(EMPLOYEES)),
		createEmployee: vi.fn(() => of(employee('e9'))),
		updateEmployee: vi.fn(() => of(employee('e1'))),
		...gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			EmployeesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			days.provider,
			{ provide: PayrollGateway, useValue: calls },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of(options.locations ?? LOCATIONS)) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['payroll.index', 'payroll.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'emp-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						opened.push({ ...ref, view });
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(EmployeesPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier, invalidate, opened, calls, days };
}

async function employees(gateway: Record<string, unknown> = {}, options: Parameters<typeof mount>[1] = {}) {
	const harness = mount(gateway, options);
	await settle(harness.fixture);
	return harness;
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const modal = (selector: string) => document.querySelector(`.emp-test-modal ${selector}`) as HTMLElement | null;
const enter = (control: Element | null | undefined, value: string) => {
	const box = control as HTMLInputElement;
	if (isList(box)) return choose(box, value);
	box.value = value;
	box.dispatchEvent(new Event('input'));
};

describe('the half-the-pay wage rule (S4)', () => {
	it('totals the six heads and works out basic and DA’s share to one decimal', () => {
		expect([...STRUCTURE_HEADS]).toEqual(['basic', 'da', 'hra', 'special', 'conveyance', 'other']);
		expect(structureCheck(structure(16_000, 0, 0, 16_000))).toEqual({
			total: 32_000,
			basicShare: 50,
			meetsHalf: true,
		});
		expect(structureCheck(structure(8_000, 0, 0, 16_000))).toEqual({
			total: 24_000,
			basicShare: 33.3,
			meetsHalf: false,
		});
		expect(structureCheck(structure(0))).toEqual({ total: 0, basicShare: 0, meetsHalf: true });
		expect(structureCheck({ basic: 10_000, da: 0 } as never)).toEqual({
			total: 10_000,
			basicShare: 100,
			meetsHalf: true,
		});
	});

	it('copies only the editable fields of an employee, with a structure of its own', () => {
		const source = employee('e1');
		const write = employeeWrite(source as never);
		expect(Object.keys(write)).not.toEqual(expect.arrayContaining(['id']));
		for (const key of ['id', 'createdAt', 'updatedAt', 'version', 'masked']) expect(write).not.toHaveProperty(key);
		expect(write).toMatchObject({ name: 'Asha Das', code: 'E-001', ifsc: 'HDFC0001234', advanceDueINR: 5_000 });
		expect(write.structure).toEqual(source.structure);
		expect(write.structure).not.toBe(source.structure);
	});
});

describe('the employees page (S3)', () => {
	it('lists each person with their location, PAN, UAN and monthly pay, those who left muted', async () => {
		const { fixture, page } = await employees();
		const rows = all(fixture, 'tbody tr');
		expect(rows).toHaveLength(2);
		expect(rows[0]?.textContent).toContain('E-001');
		expect(rows[0]?.textContent).toContain('Barasat');
		expect(rows[0]?.textContent).toContain('₹32,000');
		expect(rows[0]?.classList.contains('text-muted')).toBe(false);
		expect(rows[1]?.classList.contains('text-muted')).toBe(true);
		expect(rows[1]?.textContent).toContain('—');
		expect(page.locationName('gone')).toBe('');
		expect(page.day('2025-06-01')).toBeTruthy();
		expect(el(fixture, '#emp_add')).not.toBeNull();
		expect(all(fixture, 'button[title="edit"]')).toHaveLength(2);
		// Payfix (REQUEST-24): the staff code muted under the name, and the row's actions in one list (one row).
		expect(rows[0]?.querySelector('td small.d-block.text-muted')?.textContent?.trim()).toBe('E-001');
		expect(rows[1]?.querySelector('td small')).toBeNull();
		expect(rows[0]?.querySelectorAll('td:last-child ul > li > button[title]').length).toBeGreaterThanOrEqual(3);
	});

	it('says when there is no one, and offers no changes to someone who may not edit', async () => {
		const empty = await employees({ employees: vi.fn(() => of([])) });
		expect(el(empty.fixture, 'tbody td[colspan]')).not.toBeNull();
		const reader = await employees({}, { permissions: ['payroll.index'] });
		expect(el(reader.fixture, '#emp_add')).toBeNull();
		expect(all(reader.fixture, 'button[title="edit"]')).toHaveLength(0);
	});

	it('has no location name before the locations are read', () => {
		const { page } = mount({}, { locations: undefined });
		expect(page.locationName('l1')).toBe('');
	});
});

describe('adding and changing an employee', () => {
	it('opens a blank form at the first active location, checks the wage rule as the pay is typed, and adds them', async () => {
		const { fixture, page, opened, calls, notifier, invalidate } = await employees();
		(el(fixture, '#emp_add') as HTMLButtonElement).click();
		const popup = opened[0] as Opened;
		const redraw = () => popup.view.detectChanges();
		expect(page.editing()).toBeNull();
		expect(page.form()).toMatchObject({ name: '', locationId: 'l1', taxRegime: 'new', pfOn: true });
		// Owner lock (12 Dec 2026): no State is assumed; the API keeps the work location's.
		expect(page.form()).not.toHaveProperty('ptState');
		const save = modal('#emp_save') as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		enter(modal('#emp_name'), 'Mitali Roy');
		enter(modal('#emp_code'), 'E-003');
		// A new person joins today by the API's clock; nothing written into the page's box counts.
		expect(page.form().joinedOn).toBe('2026-12-01');
		enter(modal('#emp_joined'), '2027-12-01');
		expect(page.form().joinedOn).toBe('2026-12-01');
		pickDay(modal('#emp_joined'), '2026-11-01');
		enter(modal('#emp_pan'), 'PQRST6789K');
		enter(modal('#emp_aadhaar'), '123412341234');
		enter(modal('#emp_uan'), '100200300401');
		enter(modal('#emp_esi'), '3100123456');
		enter(modal('#emp_bank'), '50100123456789');
		enter(modal('#emp_ifsc'), 'SBIN0000001');
		enter(modal('#emp_regime'), 'old');
		(modal('#emp_pf') as HTMLInputElement).dispatchEvent(new Event('change'));
		(modal('#emp_esi_on') as HTMLInputElement).dispatchEvent(new Event('change'));
		enter(modal('#emp_adv'), '3000');
		enter(modal('#emp_adv_month'), '500');
		const pay = [...document.querySelectorAll('.emp-test-modal input[type="number"]')].filter(
			// The pay heads: not the advance, nor the income-tax figures (TX1).
			(input) =>
				!['emp_adv', 'emp_adv_month', 'emp_prev_salary', 'emp_prev_tds', 'emp_rent'].includes(input.id) &&
				!input.id.startsWith('emp_decl_'),
		);
		expect(pay).toHaveLength(6);
		enter(pay[0], '8000');
		enter(pay[3], '16000');
		redraw();
		expect(document.querySelector('.emp-test-modal')?.textContent).toContain('payroll_half_short');
		enter(pay[1], '8000');
		redraw();
		expect(document.querySelector('.emp-test-modal')?.textContent).toContain('payroll_half_ok');
		expect(save.disabled).toBe(false);
		save.click();
		await settle(fixture);
		expect(calls.createEmployee).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Mitali Roy',
				code: 'E-003',
				locationId: 'l1',
				joinedOn: '2026-11-01',
				taxRegime: 'old',
				pfOn: false,
				esiOn: false,
				structure: structure(8_000, 8_000, 0, 16_000),
				advanceDueINR: 3_000,
				advancePerMonthINR: 500,
			}),
		);
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_employee_saved');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['payroll'] });
		expect(popup.close).toHaveBeenCalled();
		(modal('.btn-close') as HTMLButtonElement).click();
		expect(popup.dismiss).toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('opens a blank form with no location when none is active', async () => {
		const { fixture, page } = await employees({}, { locations: [LOCATIONS[0]] });
		(el(fixture, '#emp_add') as HTMLButtonElement).click();
		expect(page.form().locationId).toBe('');
		page.patch({ name: 'Mitali Roy' });
		page.patchStructure('basic', 10_000);
		expect(page.form().structure.basic).toBe(10_000);
	});

	it('says under its box that a number this server can’t read is stored, and nothing for one it reads', async () => {
		for (const [unreadable, shown] of [
			[undefined, [false, false]],
			[['aadhaar'], [true, false]],
			[['bankAccount'], [false, true]],
		] as const) {
			const people = [{ ...(EMPLOYEES[0] as object), aadhaar: '', bankAccount: '', unreadable }];
			const { fixture, opened, page } = await employees({ employees: vi.fn(() => of(people)) });
			(all(fixture, 'button[title="edit"]')[0] as HTMLButtonElement).click();
			opened[0]?.view.detectChanges();
			const said = [modal('#emp_aadhaar_unreadable'), modal('#emp_bank_unreadable')];
			expect(said.map((one) => !!one)).toEqual(shown);
			for (const one of said) if (one) expect(one.textContent?.trim()).toBe('payroll_pii_unreadable');
			expect(page.form()).not.toHaveProperty('unreadable');
		}
	});

	it('opens an employee with their details and saves the change with its version', async () => {
		const { fixture, page, opened, calls } = await employees();
		(all(fixture, 'button[title="edit"]')[0] as HTMLButtonElement).click();
		expect(page.editing()?.id).toBe('e1');
		expect(page.form()).toEqual(employeeWrite(EMPLOYEES[0] as never));
		opened[0]?.view.detectChanges();
		enter(modal('#emp_location'), 'l1');
		pickDay(modal('#emp_left'), '2026-12-31');
		await page.save();
		expect(calls.updateEmployee).toHaveBeenCalledWith(
			'e1',
			expect.objectContaining({ name: 'Asha Das', leftOn: '2026-12-31', version: 3 }),
		);
		expect(calls.createEmployee).not.toHaveBeenCalled();
	});

	it('asks what kind of change a new name is, in the form’s own place', async () => {
		const { fixture, page, opened, calls, notifier } = await employees();
		const ask = vi.spyOn(DetailChanges.prototype, 'save').mockResolvedValueOnce(null);
		(all(fixture, 'button[title="edit"]')[0] as HTMLButtonElement).click();
		page.patch({ name: 'Asha Roy' });
		await page.save();
		expect([opened[0]?.close.mock.calls.length, notifier.showSuccess.mock.calls.length, page.busy()]).toEqual([
			0,
			0,
			false,
		]);
		const change = { kind: 'day', on: '2026-12-01' } as never;
		ask.mockImplementationOnce(async (_question, save) => ({ saved: await save(change), change }));
		await page.save();
		const [question, , instead] = ask.mock.lastCall ?? [];
		expect(question).toEqual({
			subject: { kind: 'employee', id: 'e1' },
			was: { name: 'Asha Das' },
			is: { name: 'Asha Roy' },
		});
		expect((instead as unknown as Opened).close).toBe(opened[0]?.close);
		expect(calls.updateEmployee).toHaveBeenLastCalledWith(
			'e1',
			expect.objectContaining({ name: 'Asha Roy', version: 3, change }),
		);
		expect(opened[0]?.close).toHaveBeenCalled();
		ask.mockRestore();
	});

	it('names a refusal, says when it simply failed, and keeps the form open', async () => {
		const createEmployee = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('employee_login_taken')))
			.mockReturnValueOnce(throwError(() => new Error('down')));
		const { fixture, page, opened, notifier } = await employees({ createEmployee });
		(el(fixture, '#emp_add') as HTMLButtonElement).click();
		page.patch({ pfOn: false });
		await page.save();
		expect(notifier.showError).toHaveBeenLastCalledWith('This login is already linked to another employee.');
		await page.save();
		expect(notifier.showError).toHaveBeenLastCalledWith("That didn't go through. Try again.");
		expect(opened[0]?.close).not.toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('saves with no form open', async () => {
		const { page, notifier } = await employees();
		page.patch({ pfOn: false });
		await page.save();
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_employee_saved');
	});
});

describe('a person’s days beside one another (date rules, Q19)', () => {
	/** Today is 1 December 2026; the law's 14 and 18, both from 30 July 2016. */
	const ages: Partial<EmployeeDayRules> = {
		youngest: [{ from: '2016-07-30', to: null, years: 14 }],
		adult: [{ from: '2016-07-30', to: null, years: 18 }],
	};
	const note = (id: string) => modal(id)?.textContent?.trim();
	const invalid = (id: string) => modal(id)?.classList.contains('is-invalid');

	it('keeps Save shut for someone under 14, says when an adolescent joins, and nothing from 18', async () => {
		const { fixture, page, opened, days } = await employees({}, { ages });
		(el(fixture, '#emp_add') as HTMLButtonElement).click();
		const redraw = async () => {
			await settle(fixture);
			(opened[0] as Opened).view.detectChanges();
		};
		await redraw();
		page.patch({ name: 'Rina Das' });
		await redraw();
		expect(days.asked.map(({ field, record }) => [field, record])).toEqual([['employee.joinedOn', undefined]]);
		expect([note('#emp_age_unknown'), note('#emp_adolescent')]).toEqual(['payroll_age_unknown', undefined]);
		const save = modal('#emp_save') as HTMLButtonElement;
		expect(save.disabled).toBe(false);
		// 13 years old: the joining day and the birth date both say so.
		pickDay(modal('#emp_dob'), '2013-02-10');
		await redraw();
		expect([save.disabled, invalid('#emp_joined'), invalid('#emp_dob')]).toEqual([true, true, true]);
		// 16 years old.
		pickDay(modal('#emp_dob'), '2010-05-03');
		await redraw();
		expect([save.disabled, note('#emp_adolescent'), note('#emp_age_unknown')]).toEqual([
			false,
			'payroll_adolescent_rules',
			undefined,
		]);
		// 18 on the joining day.
		pickDay(modal('#emp_dob'), '2008-12-01');
		await redraw();
		expect([save.disabled, note('#emp_adolescent')]).toEqual([false, undefined]);
	});

	it('refuses a leaving before the joining, and leaves an untouched record alone', async () => {
		const people = [{ ...(EMPLOYEES[0] as object), dateOfBirth: null }];
		const { fixture, page, opened } = await employees({ employees: vi.fn(() => of(people)) }, { ages });
		(all(fixture, 'button[title="edit"]')[0] as HTMLButtonElement).click();
		const redraw = async () => {
			await settle(fixture);
			(opened[0] as Opened).view.detectChanges();
		};
		await redraw();
		const save = modal('#emp_save') as HTMLButtonElement;
		// No birth date is on record, and the joining day is as it was: nothing to say.
		expect([save.disabled, note('#emp_age_unknown')]).toEqual([false, undefined]);
		pickDay(modal('#emp_left'), '2025-05-31');
		await redraw();
		expect([save.disabled, invalid('#emp_left')]).toEqual([true, true]);
		pickDay(modal('#emp_left'), '2025-06-01');
		await redraw();
		expect([save.disabled, page.form().leftOn]).toEqual([false, '2025-06-01']);
		pickDay(modal('#emp_left'), '');
		expect(page.form().leftOn).toBeNull();
		// Taken away, the joining day is asked for again.
		pickDay(modal('#emp_joined'), '');
		await redraw();
		expect(save.disabled).toBe(true);
	});
});
