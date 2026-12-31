import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EmployeesPage, employeeWrite } from './employees-page';

/** The employee form: whose login opens My attendance (IB-6), pay from before the books, and a template by yearly cost. */

const person = (over: object = {}) => ({
	id: 'e1',
	name: 'Test Person',
	code: 'E-001',
	designation: '',
	department: '',
	userId: null,
	locationId: 'l1',
	joinedOn: '2025-06-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: '1990-05-01',
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: false,
	structure: { basic: 16_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	version: 3,
	...over,
});
const LOGINS = [
	{
		userId: 'u1',
		name: 'First Login',
		email: 'first@example.test',
		active: true,
		marksAttendance: true,
		employeeId: 'e1',
	},
	{ userId: 'u2', name: 'Second Login', email: '', active: true, marksAttendance: false, employeeId: null },
	{ userId: 'u3', name: 'Third Login', email: '', active: false, marksAttendance: true, employeeId: null },
	{
		userId: 'u4',
		name: 'Fourth Login',
		email: '',
		active: true,
		marksAttendance: true,
		employeeId: 'e9',
		employeeName: 'Other Person',
	},
];
const OPENING = [
	{
		year: '2026-27',
		note: 'Old payroll',
		months: [
			{ month: '2026-04', paidDays: 30, heads: { basic: 16_000 }, tdsINR: 0, pfINR: 0, esiINR: 0, ptINR: 0 },
			{ month: '2026-05', paidDays: 31, heads: { basic: 0 }, tdsINR: 0, pfINR: 0, esiINR: 0, ptINR: 0 },
		],
	},
];

async function open(employee: object = person(), preview: object = { structure: { basic: 20_000 }, fits: true }) {
	const gateway = {
		employees: () => of([employee]),
		rules: () => of([]),
		schemes: () => of({}),
		structures: () => of([{ id: 't1', name: 'Yearly', basis: 'ctc', components: [] }]),
		employeeLogins: () => of(LOGINS),
		openingPay: () => of(null),
		previewStructure: vi.fn((..._args: unknown[]) => of(preview) as never),
		updateEmployee: vi.fn((..._args: unknown[]) => of({}) as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: PayrollGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: () => ['payroll.index', 'payroll.edit'] } },
			{ provide: NgbModal, useValue: { open: () => ({ close: vi.fn(), dismiss: vi.fn() }) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => 'en',
					selectTranslation: () => of({}),
				},
			},
		],
	});
	TestBed.overrideComponent(EmployeesPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(EmployeesPage);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const page = fixture.componentInstance;
	page.open({} as never, employee as never);
	await settle();
	return { page, gateway, notifier };
}

describe('the login of an employee', () => {
	it('is picked from every account: another person’s can’t be, one switched off says so', async () => {
		const { page } = await open();
		expect(page.loginOptions()).toEqual([
			{ value: '', label: 'payroll_emp_login_none' },
			{ value: 'u1', label: 'First Login · first@example.test', disabled: false },
			{ value: 'u2', label: 'Second Login', disabled: false },
			{ value: 'u3', label: 'payroll_emp_login_off(Third Login)', disabled: false },
			{ value: 'u4', label: 'payroll_emp_login_linked(Fourth Login|Other Person)', disabled: true },
		]);
	});

	it('says why it would not open My attendance', async () => {
		const { page } = await open();
		const note = (userId: string | null) => {
			page.form.update((form) => ({ ...form, userId }) as never);
			return page.loginNote();
		};
		expect([note(null), note('u1'), note('u2'), note('u3')]).toEqual([
			null,
			null,
			'payroll_emp_login_no_mark_note',
			'payroll_emp_login_off_note',
		]);
	});

	it('that the list does not hold stays offered, so opening the form never drops it', async () => {
		const { page } = await open(person({ userId: 'gone' }));
		expect(page.loginOptions()[1]).toEqual({ value: 'gone', label: 'gone' });
	});
});

describe('pay from before the books start (GL-1)', () => {
	it('is carried as saved in a copy, and saved again without its empty months', async () => {
		const employee = person({ openingPay: OPENING });
		const copy = employeeWrite(employee as never).openingPay;
		expect(copy).toEqual(OPENING);
		expect(copy?.[0]?.months[0]?.heads).not.toBe(OPENING[0]?.months[0]?.heads);
		const { page, gateway } = await open(employee);
		await page.save();
		const saved = gateway.updateEmployee.mock.lastCall?.[1] as { openingPay: typeof OPENING };
		expect(saved.openingPay.map((year) => year.months.map((month) => month.month))).toEqual([['2026-04']]);
	});
});

describe('a structure by yearly cost', () => {
	it('is worked out with the person’s schemes and kept with its template and cost', async () => {
		const { page, gateway } = await open();
		page.templateId.set('t1');
		page.templatePay.set(300_000);
		await page.applyTemplate();
		expect(gateway.previewStructure).toHaveBeenCalledWith({
			components: [],
			payINR: 300_000,
			ctc: page.templateFromCtc(),
			pfOn: true,
			esiOn: false,
		});
		expect(page.form()).toMatchObject({
			templateId: 't1',
			ctcYearINR: 300_000,
			structure: { basic: 20_000, da: 0 },
		});
	});

	it('is refused when the rest would fall below nothing, and the form keeps what it had', async () => {
		const { page, notifier } = await open(person(), { structure: { basic: 1 }, fits: false });
		page.templateId.set('t1');
		page.templatePay.set(1_000);
		await page.applyTemplate();
		expect(notifier.showError).toHaveBeenCalledWith('rev_check_rest_below_zero');
		expect(page.form().structure.basic).toBe(16_000);
	});
});
