import type { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

/**
 * Payroll (accounts brief S): employees, structures, attendance, runs and payslips, advances, statutory returns.
 *
 * A page asks for See payroll (the section's default in `routes/content.routes.ts`, what the server asks for payroll's
 * reads since 23 Dec 2026, when payroll left the books' permissions) unless it says otherwise here: the attendance
 * pages (either attendance permission, as the menu has it), a person's own pages, and a payslip's edit page (Prepare
 * payroll). Increments opens with See payroll, as its read on the server does; its buttons ask for Prepare payroll.
 */
export default [
	{ path: '', pathMatch: 'full', redirectTo: 'runs' },
	{ path: 'employees', loadComponent: () => import('./employees-page').then((m) => m.EmployeesPage) },
	{
		path: 'employees/:id/calendar',
		data: asks(['attendance.index', 'attendance.export']),
		loadComponent: () => import('./employee-calendar-page').then((m) => m.EmployeeCalendarPage),
	},
	{
		path: 'attendance',
		data: asks(['attendance.index', 'attendance.export']),
		loadComponent: () => import('./attendance-page').then((m) => m.AttendancePage),
	},
	// L A (section 15): Apply leave for someone (P12) and Ask for leave (P11), each a page.
	{
		path: 'attendance/leave',
		loadComponent: () => import('./leave/leave-page').then((m) => m.LeavePage),
		data: { mode: 'someone', ...asks('attendance.index') },
	},
	{
		path: 'my-attendance',
		data: asks('attendance.use'),
		loadComponent: () => import('./my-attendance-page').then((m) => m.MyAttendancePage),
	},
	{
		path: 'my-attendance/leave',
		loadComponent: () => import('./leave/leave-page').then((m) => m.LeavePage),
		data: { mode: 'self', ...asks('attendance.use') },
	},
	{ path: 'runs', loadComponent: () => import('./payroll-run-page').then((m) => m.PayrollRunPage) },
	{
		path: 'runs/:month/payslips/:employeeId/edit',
		data: asks('payroll.edit'),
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
	{
		path: 'increments',
		loadComponent: () => import('./increments-page').then((m) => m.IncrementsPage),
	},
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
