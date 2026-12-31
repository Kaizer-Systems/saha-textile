import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EmployeesPage, employeeWrite } from './employees-page';

import type { EmployeeDayRules, EmployeeView } from '@saha-textile/contracts';

/**
 * The pension scheme's ticks on the employee form: who is in the scheme (EPS), and somebody past its age who has put the
 * pension off. The ages come from the labour law's dated values and the wage ceiling from the payroll rules.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const person = (over: Record<string, unknown> = {}) =>
	({
		id: 'e1',
		name: 'Asha Das',
		code: 'E-001',
		designation: '',
		department: '',
		userId: null,
		locationId: 'l1',
		joinedOn: '2025-06-01',
		leftOn: null,
		pan: 'ABCDE1234F',
		aadhaar: 'XXXX XXXX 1234',
		uan: '',
		esiNumber: '',
		ptState: '27',
		taxRegime: 'new',
		dateOfBirth: null,
		taxDeclarations: [],
		bankAccount: '',
		ifsc: '',
		pfOn: true,
		esiOn: false,
		structure: { basic: 16_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		advanceDueINR: 0,
		advancePerMonthINR: 0,
		masked: true,
		createdAt: '2026-04-01T00:00:00.000Z',
		updatedAt: '2026-04-01T00:00:00.000Z',
		version: 1,
		...over,
	}) as unknown as EmployeeView;

const en = JSON.parse(readFileSync(resolve('public/assets/i18n/en.json'), 'utf8')) as Record<string, string>;
const age = (years: number, from = '2025-11-21') => ({ from, to: null, years });
const LAW = { pensionUntil: [age(58)], pensionPutOffUntil: [age(60, '2026-06-29')] };
const RULES = [
	{ from: '2026-04-01', pfWageCapPaise: 1_500_000 },
	{ from: '2026-09-17', pfWageCapPaise: 2_500_000 },
];

async function employees(people: EmployeeView[], ages: Partial<EmployeeDayRules> = LAW, rules: unknown[] = RULES) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.epn-test-modal').forEach((node) => node.remove());
	const views: { detectChanges: () => void }[] = [];
	const updateEmployee = vi.fn((_id: string, _edit: Record<string, unknown>) => of(people[0]));
	TestBed.configureTestingModule({
		imports: [
			EmployeesPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits('2026-12-01', {}, ages).provider,
			{
				provide: PayrollGateway,
				useValue: { employees: vi.fn(() => of(people)), rules: vi.fn(() => of(rules)), updateEmployee },
			},
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([{ id: 'l1', name: 'Barasat', active: true }])) },
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['payroll.index', 'payroll.edit']) } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const view = content.createEmbeddedView({ $implicit: { close: vi.fn(), dismiss: vi.fn() } });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'epn-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return { close: vi.fn(), dismiss: vi.fn() };
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(EmployeesPage);
	fixture.detectChanges();
	await settle(fixture);
	const redraw = async () => {
		views.at(-1)?.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		views.at(-1)?.detectChanges();
	};
	/** Opens the first person's form and lets its reads come in. */
	const form = async () => {
		(fixture.nativeElement.querySelector('.ri-pencil-line')?.closest('button') as HTMLButtonElement).click();
		await settle(fixture);
		await redraw();
	};
	return { fixture, page: fixture.componentInstance, redraw, form, updateEmployee };
}

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
	[...document.querySelectorAll('.epn-test-modal')].at(-1)?.querySelector(`#${id}`) as T | null;

const words = (id: string) => field<HTMLElement>(id)?.textContent?.replace(/\s+/g, ' ').trim();
const press = async (id: string, redraw: () => Promise<void>) => {
	(field(id) as HTMLInputElement).click();
	await redraw();
};

describe('the pension scheme’s tick', () => {
	it('is on for a record that says nothing, stands under PF, and says who may be left out by the law’s figures', async () => {
		const { form, redraw } = await employees([person()]);
		await form();
		expect(field('emp_eps')?.checked).toBe(true);
		expect(words('emp_eps_help')).toContain('who has reached 58');
		expect(words('emp_eps_help')).toContain(
			'before 17 Sept 2026, their PF wages must also have been above ₹25,000',
		);
		expect(field('emp_eps_put_off')).toBeNull();
		await press('emp_pf', redraw);
		expect([field('emp_eps'), field('emp_eps_help')]).toEqual([null, null]);
	});

	it('is sent as it stands, off and on again', async () => {
		const { page, form, redraw } = await employees([person({ inPensionScheme: false })]);
		expect(employeeWrite(person())).not.toHaveProperty('inPensionScheme');
		await form();
		expect(field('emp_eps')?.checked).toBe(false);
		expect(page.form().inPensionScheme).toBe(false);
		await press('emp_eps', redraw);
		expect(page.form().inPensionScheme).toBe(true);
		await press('emp_eps', redraw);
		expect(page.form().inPensionScheme).toBe(false);
	});

	it('says nothing about an age or a ceiling no rule names', async () => {
		for (const [ages, rules] of [
			[{}, RULES],
			[LAW, []],
		] as const) {
			const { form } = await employees([person()], ages, [...rules]);
			await form();
			expect(field('emp_eps')?.checked).toBe(true);
			expect(field('emp_eps_help')).toBeNull();
		}
	});
});

describe('the birth date the pay run ends the pension share by', () => {
	const save = async (redraw: () => Promise<void>) => press('emp_save', redraw);

	it('is asked for under its box when a member of the scheme is saved without one, and nothing is sent', async () => {
		const { form, redraw, updateEmployee, page } = await employees([person()]);
		await form();
		expect(field('emp_dob_needed')).toBeNull();
		await save(redraw);
		expect(words('emp_dob_needed')).toBe('Fill in the date of birth: the pay run ends the pension share by it.');
		expect(field('emp_dob')?.classList.contains('is-invalid')).toBe(true);
		expect(document.activeElement).toBe(field('emp_dob'));
		expect(updateEmployee).not.toHaveBeenCalled();
		// Filled in, the words go and the form is sent.
		page.patch({ dateOfBirth: '1990-05-01' });
		await redraw();
		expect([field('emp_dob_needed'), field('emp_dob')?.classList.contains('is-invalid')]).toEqual([null, false]);
		await save(redraw);
		expect(updateEmployee.mock.calls[0]?.[1]).toMatchObject({ dateOfBirth: '1990-05-01' });
	});

	it('isn’t asked of somebody outside the scheme, and not again in the next form until Save is pressed', async () => {
		const { form, redraw, updateEmployee } = await employees([person()]);
		await form();
		await save(redraw);
		await press('emp_eps', redraw);
		expect(field('emp_dob_needed')).toBeNull();
		await save(redraw);
		expect(updateEmployee.mock.calls[0]?.[1]).toMatchObject({ dateOfBirth: null, inPensionScheme: false });
		await form();
		expect(field('emp_dob_needed')).toBeNull();
	});
});

describe('somebody past the scheme’s age', () => {
	const PAST = person({ dateOfBirth: '1968-12-01', pensionPutOff: true });

	it('has a second tick for a pension put off, with the age it may be paid until', async () => {
		const { page, form, redraw } = await employees([PAST]);
		await form();
		expect(field('emp_eps_put_off')?.checked).toBe(true);
		expect(words('emp_eps_put_off_help')).toContain('This person has reached 58');
		expect(words('emp_eps_put_off_help')).toContain('possible until 60');
		await press('emp_eps_put_off', redraw);
		expect(page.form().pensionPutOff).toBe(false);
		// Outside the scheme there is nothing to put off.
		await press('emp_eps', redraw);
		expect(field('emp_eps_put_off')).toBeNull();
	});

	it('is asked from the birthday on, and only while the law lets anybody put the pension off', async () => {
		const day = await employees([person({ dateOfBirth: '1968-12-02' })]);
		await day.form();
		expect(field('emp_eps_put_off')).toBeNull();
		const law = await employees([PAST], { ...LAW, pensionPutOffUntil: [] });
		await law.form();
		expect(words('emp_eps_help')).toContain('58');
		expect(field('emp_eps_put_off')).toBeNull();
	});
});
