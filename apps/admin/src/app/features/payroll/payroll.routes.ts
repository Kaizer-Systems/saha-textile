import type { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

/** Payroll (accounts brief S): employees, structures, attendance, runs and payslips, advances, statutory returns. */
export default [
	{ path: '', pathMatch: 'full', redirectTo: 'runs' },
	{ path: 'employees', loadComponent: () => import('./employees-page').then((m) => m.EmployeesPage) },
	{
		path: 'employees/:id/calendar',
		loadComponent: () => import('./employee-calendar-page').then((m) => m.EmployeeCalendarPage),
	},
	{ path: 'attendance', loadComponent: () => import('./attendance-page').then((m) => m.AttendancePage) },
	// L A (section 15): Apply leave for someone (P12) and Ask for leave (P11), each a page.
	{
		path: 'attendance/leave',
		loadComponent: () => import('./leave/leave-page').then((m) => m.LeavePage),
		data: { mode: 'someone' },
	},
	{
		path: 'my-attendance',
		loadComponent: () => import('./my-attendance-page').then((m) => m.MyAttendancePage),
	},
	{
		path: 'my-attendance/leave',
		loadComponent: () => import('./leave/leave-page').then((m) => m.LeavePage),
		data: { mode: 'self' },
	},
	{ path: 'runs', loadComponent: () => import('./payroll-run-page').then((m) => m.PayrollRunPage) },
	{
		path: 'runs/:month/payslips/:employeeId/edit',
		loadComponent: () => import('./payslip-edit-page').then((m) => m.PayslipEditPage),
	},
	{
		path: 'runs/:month/payslips/:employeeId',
		loadComponent: () => import('./payslip-page').then((m) => m.PayslipPage),
	},
	{
		path: 'structures',
		loadComponent: () => import('./salary-structures-page').then((m) => m.SalaryStructuresPage),
	},
	{ path: 'increments', loadComponent: () => import('./increments-page').then((m) => m.IncrementsPage) },
	{ path: 'advances', loadComponent: () => import('./advances-page').then((m) => m.AdvancesPage) },
	{ path: 'advances/:employeeId', loadComponent: () => import('./advances-page').then((m) => m.AdvancesPage) },
	// Salesman and commission brief (S2, S12): the month for everyone, one person's statement, and My commission.
	// Each asks what its route on the server asks: See payroll for everyone's, Use attendance for one's own.
	{
		path: 'commission',
		loadComponent: () => import('./commission-page').then((m) => m.CommissionPage),
		data: asks('payroll.index'),
	},
	{
		path: 'commission/:employeeId',
		loadComponent: () => import('./commission-page').then((m) => m.CommissionPage),
		data: asks('payroll.index'),
	},
	{
		path: 'my-commission',
		loadComponent: () => import('./commission-page').then((m) => m.CommissionPage),
		data: { mine: true, ...asks('attendance.use') },
	},
	{
		path: 'statutory',
		loadComponent: () => import('./statutory-returns-page').then((m) => m.StatutoryReturnsPage),
	},
] satisfies Routes;
