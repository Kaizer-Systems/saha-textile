import { describe, expect, it, vi } from 'vitest';

import { menu } from '@shared/data/menu';

import { menuTrail, Sidebar } from './sidebar';

import type { IMenu } from '@data-access/interfaces/menu.interface';

/**
 * Brief "Dropdowns, alerts and screen polish" (ins-menu, 19 Dec 2026): the group holding the page stays open with the
 * page marked, matched on the whole path, the query and fragment left out.
 */

const titles = (trail: IMenu[]) => trail.map((item) => item.title);

describe('menuTrail', () => {
	it('finds an Insights page and its group, whatever dates the address carries', () => {
		expect(titles(menuTrail(menu, '/insights/deep?preset=last_30_days&compare=last_year'))).toEqual([
			'ins_menu',
			'ins_tab_deep',
		]);
		expect(titles(menuTrail(menu, '/insights/sales#top'))).toEqual(['ins_menu', 'ins_tab_sales']);
	});

	it('keeps Accounts, Cash and Payroll open on their pages and on the pages under them', () => {
		expect(titles(menuTrail(menu, '/accounts/overview'))).toEqual(['accounts', 'accounts_overview']);
		expect(titles(menuTrail(menu, '/accounts/vouchers/drafts'))).toEqual(['accounts', 'accounts_vouchers']);
		expect(titles(menuTrail(menu, '/cash/today'))).toEqual(['cash', 'cash_today']);
		expect(titles(menuTrail(menu, '/payroll/runs/run_1'))).toEqual(['payroll', 'payroll_runs']);
	});

	it('takes the longest path that fits, and only whole parts of it', () => {
		expect(titles(menuTrail(menu, '/product/bundles'))).toEqual(['products', 'bundles']);
		expect(titles(menuTrail(menu, '/product/edit/prd_1'))).toEqual(['products', 'all products']);
		expect(titles(menuTrail(menu, '/dashboard'))).toEqual(['dashboard']);
		expect(menuTrail(menu, '/dashboards')).toEqual([]);
		expect(menuTrail(menu, '/insights')).toEqual([]);
		expect(menuTrail([], '/dashboard')).toEqual([]);
	});

	it('walks groups inside groups', () => {
		const deep: IMenu[] = [
			{ id: 1, title: 'a', children: [{ id: 2, title: 'b', children: [{ id: 3, title: 'c', path: '/c' }] }] },
		];
		expect(titles(menuTrail(deep, '/c/1'))).toEqual(['a', 'b', 'c']);
	});
});

describe('the earlier first-part matcher (kept for the end-of-project clean-up, DI1)', () => {
	it('still opens a group whose child is the address', () => {
		const self = { activeMenuRecursive: Sidebar.prototype.activeMenuRecursive, onItemSelected: vi.fn() };
		const child: IMenu = { id: 3, path: '/product', active: false };
		const group: IMenu = { id: 2, active: false, children: [child] };
		self.activeMenuRecursive(group, 'product');
		expect(child.active).toBe(true);
		expect(group.active).toBe(true);
		expect(self.onItemSelected).toHaveBeenCalledWith(group, true);
		// With or without the leading slash, at the top or inside a group.
		const top: IMenu = { id: 9, path: '/x', active: false };
		self.activeMenuRecursive(top, 'x');
		expect(top.active).toBe(true);
		const again: IMenu = { id: 4, active: false, children: [{ id: 5, path: '/y', active: false }] };
		self.activeMenuRecursive(again, '/y');
		expect(again.active).toBe(true);
	});
});
