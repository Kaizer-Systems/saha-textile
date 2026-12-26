import { describe, expect, it } from 'vitest';

import routes from './payroll.routes';

describe('the payroll routes', () => {
	it('opens the runs by default and loads a page for each payroll screen', async () => {
		expect(routes[0]).toEqual({ path: '', pathMatch: 'full', redirectTo: 'runs' });
		const pages: Record<string, string> = {};
		for (const route of routes)
			if ('loadComponent' in route) pages[route.path] = ((await route.loadComponent()) as { name: string }).name;
		expect(pages).toEqual({
			employees: 'EmployeesPage',
			'employees/:id/calendar': 'EmployeeCalendarPage',
			attendance: 'AttendancePage',
			'attendance/leave': 'LeavePage',
			'my-attendance': 'MyAttendancePage',
			'my-attendance/leave': 'LeavePage',
			increments: 'IncrementsPage',
			'runs/:month/payslips/:employeeId/edit': 'PayslipEditPage',
			runs: 'PayrollRunPage',
			'runs/:month/payslips/:employeeId': 'PayslipPage',
			structures: 'SalaryStructuresPage',
			advances: 'AdvancesPage',
			'advances/:employeeId': 'AdvancesPage',
			commission: 'CommissionPage',
			'commission/:employeeId': 'CommissionPage',
			'my-commission': 'CommissionPage',
			statutory: 'StatutoryReturnsPage',
		});
		// L A: the leave pages say whose form they are.
		expect(routes.filter((r) => r.path.endsWith('/leave')).map((r) => [r.path, r.data])).toEqual([
			['attendance/leave', { mode: 'someone', permission: 'attendance.index' }],
			['my-attendance/leave', { mode: 'self', permission: 'attendance.use' }],
		]);
	}, 60_000);
});
