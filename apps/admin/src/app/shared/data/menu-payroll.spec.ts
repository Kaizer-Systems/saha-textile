import { describe, expect, it } from 'vitest';

import { menu } from './menu';

/**
 * The Payroll menu (brief 26 AT1, AT2): shown for payroll, for a person's own attendance, or for a store's. Its entries
 * ask for the Payroll permissions, as their pages and the server do; the books' permissions open none of them
 * (23 Dec 2026, when payroll left the books' permissions).
 */

const payroll = menu.find((item) => item.title === 'payroll');
const child = (path: string) => payroll?.children?.find((item) => item.path === path);

describe('the Payroll menu', () => {
	it('shows for anyone who sees payroll, marks their own attendance, or sees a store’s', () => {
		expect(payroll?.acl_permission).toEqual([
			'attendance.use',
			'attendance.index',
			'attendance.export',
			'payroll.index',
		]);
	});

	it('opens a person’s own attendance and commission first, and Attendance for a store’s month', () => {
		expect(payroll?.children?.[0]).toMatchObject({
			parent_id: 27,
			title: 'payroll_my_attendance',
			path: '/payroll/my-attendance',
			type: 'link',
			level: 2,
			permission: ['attendance.use'],
		});
		expect(payroll?.children?.[1]).toMatchObject({
			path: '/payroll/my-commission',
			permission: ['attendance.use'],
		});
		// AC A: either code opens it (the sidebar takes any one of a level's acl_permission).
		expect(child('/payroll/attendance')?.permission).toBeUndefined();
		expect(child('/payroll/attendance')?.acl_permission).toEqual(['attendance.index', 'attendance.export']);
	});

	it('opens every other payroll page with See payroll', () => {
		const seePayroll = payroll?.children
			?.filter((item) => item.permission?.includes('payroll.index'))
			.map((item) => [item.path, item.permission]);
		expect(seePayroll).toEqual([
			['/payroll/employees', ['payroll.index']],
			['/payroll/structures', ['payroll.index']],
			['/payroll/runs', ['payroll.index']],
			['/payroll/increments', ['payroll.index']],
			['/payroll/advances', ['payroll.index']],
			['/payroll/commission', ['payroll.index']],
			['/payroll/statutory', ['payroll.index']],
		]);
	});

	it('opens Increments to read with See payroll, not only for someone who may edit', () => {
		expect(child('/payroll/increments')).toMatchObject({
			parent_id: 27,
			title: 'payroll_increments',
			type: 'link',
			level: 2,
			permission: ['payroll.index'],
		});
	});

	it('opens no entry, nor the group, with a permission of the books', () => {
		const asked = [payroll, ...(payroll?.children ?? [])].flatMap((item) => [
			...(item?.permission ?? []),
			...(item?.acl_permission ?? []),
		]);
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.filter((code) => code.startsWith('accounts.'))).toEqual([]);
	});
});
