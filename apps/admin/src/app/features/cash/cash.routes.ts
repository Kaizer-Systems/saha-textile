import type { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

/**
 * Cash (accounts brief O, P): today's sheet, the sheets, differences, petty expenses, expense claims, exchanges at the
 * counter and the counter summary. The counter's two pages ask for running a cash sheet; the rest for See cash pages.
 */
export default [
	{ path: '', pathMatch: 'full', redirectTo: 'today' },
	{ path: 'today', loadComponent: () => import('./today-sheet').then((m) => m.CashTodayPage) },
	{ path: 'sheets', loadComponent: () => import('./cash-sheets-list').then((m) => m.CashSheetsListPage) },
	{ path: 'sheets/:id', loadComponent: () => import('./cash-sheet-page').then((m) => m.CashSheetPage) },
	{
		path: 'differences',
		data: { differences: true },
		loadComponent: () => import('./cash-sheets-list').then((m) => m.CashSheetsListPage),
	},
	{ path: 'petty', loadComponent: () => import('./petty-list').then((m) => m.CashPettyListPage) },
	{ path: 'claims', loadComponent: () => import('./claims-list').then((m) => m.CashClaimsListPage) },
	{ path: 'claims/:id', loadComponent: () => import('./claim-page').then((m) => m.CashClaimPage) },
	{
		path: 'exchange',
		data: asks('cash.count'),
		loadComponent: () => import('./counter-exchange').then((m) => m.CounterExchangePage),
	},
	{
		path: 'exchange/:orderId',
		data: asks('cash.count'),
		loadComponent: () => import('./counter-exchange').then((m) => m.CounterExchangePage),
	},
	{
		path: 'counter-summary',
		data: asks('cash.count'),
		loadComponent: () => import('./counter-summary').then((m) => m.CounterSummaryPage),
	},
] satisfies Routes;
