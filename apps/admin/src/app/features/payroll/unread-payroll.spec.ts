// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import { TODAY, list, openPage, saysNoneOnlyWhenRead } from '@shared/ui/read-failed/read-failed.testing';

import { AdvancesPage } from './advances-page';
import { AttendancePenalties } from './attendance-penalties';
import { PersonCalendar } from './calendars/person-calendar';
import { EmployeesPage } from './employees-page';
import { IncrementsPage } from './increments-page';
import { MyAttendancePage } from './my-attendance-page';
import { PayslipEditPage } from './payslip-edit-page';
import { SalaryStructuresPage } from './salary-structures-page';
import { StatutoryReturnsPage } from './statutory-returns-page';

/** "Nobody has a penalty" and "no advances" are said of the pay only after an answer. */
const me = {
	name: 'Asha Das',
	locationName: 'Main shop',
	today: '2026-12-31',
	present: 20,
	day: null,
	shift: { start: '10:00', end: '19:00' },
	leave: [],
	penalties: [],
};
const row = {
	employeeId: 'e1',
	name: 'Asha Das',
	locationId: 'l1',
	paidDays: 30,
	grossPaise: 2_000_000,
	pfWagesPaise: 0,
	pfEmployeePaise: 0,
	pfEmployerPaise: 0,
	epsPaise: 0,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 0,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 2_000_000,
	stateCode: '19',
	headsPaise: { basic: 1_000_000, hra: 500_000, special: 500_000 },
};
const rules = {
	id: 'v5',
	from: '2026-04-01',
	pfRatePct: 12,
	pfWageCapPaise: 1_500_000,
	epsRatePct: 8.33,
	epsCapPaise: 125_000,
	esiEmployeePct: 0.75,
	esiEmployerPct: 3.25,
	esiGrossLimitPaise: 2_100_000,
	states: [],
};
const employee = {
	id: 'e1',
	name: 'Asha Das',
	pfOn: false,
	esiOn: false,
	gender: 'woman',
	skillLevel: 'skilled',
	joinedOn: '2020-01-01',
	structure: { basic: 10_000, da: 0, hra: 5_000, special: 5_000, conveyance: 0, other: 0 },
};
const payslip = {
	type: PayslipEditPage,
	none: 'pe_checks_none',
	with: { params: { month: '2026-11', employeeId: 'e1' } },
	answers: {
		'payroll/runs/2026-11': { month: '2026-11', status: 'draft', rows: [row] },
		'payroll/employees': [employee],
		'payroll/rules': [rules],
	},
};

saysNoneOnlyWhenRead([
	list({ name: 'the advances', read: 'payroll/advances', none: 'payroll_advances_none', type: AdvancesPage }),
	list({
		name: 'what was paid over',
		read: 'payroll/overpayments',
		none: 'payroll_paid_over_none',
		type: AdvancesPage,
		open: (page) => page.tab.set('paid_over'),
	}),
	list({
		name: 'the penalties of a month',
		read: 'attendance/penalties',
		none: 'pnc_nobody',
		type: AttendancePenalties,
		with: { inputs: { month: '2026-11', locationId: 'l1' } },
	}),
	list({ name: 'the employees', read: 'payroll/employees', none: 'payroll_no_employees', type: EmployeesPage }),
	list({
		name: 'a person’s own days',
		read: 'attendance/me/2026-12',
		none: 'att_no_days',
		type: MyAttendancePage,
		answers: { 'attendance/me': me },
		with: { leaveOut: [PersonCalendar] },
		open: (page) => page.showDays.set(true),
	}),
	list({
		name: 'the returns of the payroll',
		read: 'payroll/statutory',
		none: 'payroll_statutory_none',
		type: StatutoryReturnsPage,
	}),
	list({
		name: 'the contributions paid late',
		read: 'payroll/statutory/late',
		none: 'payroll_statutory_late_none',
		type: StatutoryReturnsPage,
		open: (page) => page.tab.set('late'),
	}),
	list({
		name: 'the salary structures',
		read: 'payroll/structures',
		none: 'payroll_structures_none',
		type: SalaryStructuresPage,
	}),
	list({
		name: 'the people of an increment',
		read: 'payroll/employees',
		none: 'payroll_no_employees',
		type: IncrementsPage,
	}),
	list({
		name: 'the people a wage notice raises',
		read: 'payroll/wage-notices/n1',
		none: 'payroll_no_employees',
		type: IncrementsPage,
		with: { query: { notice: 'n1' } },
		answers: TODAY,
		empty: { dated: '2026-12-01', from: '2026-12-01', months: [], paidIn: null, owedINR: 0, people: [] },
	}),
	list({ name: 'the checks of a payslip, its month', read: 'payroll/runs/2026-11', ...payslip }),
	list({ name: 'the checks of a payslip, its rules', read: 'payroll/rules', ...payslip }),
]);

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('the years of a person’s Form 16 are "none" only after an answer', async () => {
	const shop = new ShopAnswers();
	shop.refuses.set('payroll/employees/e1/form16', 500);
	const { el, settle } = await openPage(shop, { type: EmployeesPage, answers: { 'payroll/employees': [employee] } });
	el.querySelector<HTMLButtonElement>('#emp_form16_e1')?.click();
	await settle();
	const popup = () => document.querySelector('ngb-modal-window');
	const said = () => [!!popup()?.querySelector('app-read-failed'), popup()?.textContent?.includes('emp_form16_none')];
	expect(said()).toEqual([true, false]);
	shop.refuses.delete('payroll/employees/e1/form16');
	popup()?.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(said()).toEqual([false, true]);
});
