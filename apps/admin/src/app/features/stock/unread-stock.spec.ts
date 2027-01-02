// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { TransfersListPage } from '@features/transfers/transfers-list';
import { WorklistPage } from '@features/worklist/worklist-page';
import {
	TODAY,
	figure,
	list,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
	showsFiguresOnlyWhenRead,
} from '@shared/ui/read-failed/read-failed.testing';

import { Approvals } from './approvals';
import { CountList } from './count-list';
import { Held } from './held';
import { Reorder } from './reorder';
import { Reports } from './reports';
import { StockItem } from './stock-item';
import { StockList } from './stock-list';

/** "Nothing held" and "nothing waiting" are said of the stock only after an answer. */
saysNoneOnlyWhenRead([
	list({ name: 'the stock', read: 'stock', none: 'no_records_found', type: StockList }),
	list({ name: 'the pieces held', read: 'stock/held', none: 'nothing_held', type: Held }),
	list({ name: 'the changes to approve', read: 'stock/approvals', none: 'nothing_waiting', type: Approvals }),
	list({ name: 'what needs buying again', read: 'stock-reports/reorder', none: 'nothing_to_reorder', type: Reorder }),
	list({ name: 'the counts', read: 'stock-counts', none: 'no_counts_yet', type: CountList }),
	list({
		name: 'the bills not paid',
		read: 'stock-reports/unpaid-bills',
		none: 'no_unpaid_bills',
		type: Reports,
		with: { data: { tab: 'unpaid' } },
		open: (page) => page.tab.set('unpaid'),
	}),
	list({ name: 'the transfers', read: 'transfers', none: 'no_records_found', type: TransfersListPage }),
	list({ name: 'what waits for someone', read: 'worklist', none: 'wl_none', type: WorklistPage }),
	list({
		name: 'what someone asked for',
		read: 'worklist/mine',
		none: 'wl_none',
		type: WorklistPage,
		open: (page) => page.scope.set('asked'),
	}),
]);

saysGoneOnlyWhenGone([
	record({ name: 'an item of the stock', read: 'stock/items/one', gone: 'stock_item_not_found', type: StockItem }),
]);

showsFiguresOnlyWhenRead([
	figure({
		name: 'what needs buying again',
		read: 'stock-reports/reorder',
		says: {
			'button.btn-sm:nth-child(1)': ['filter_all', 'filter_all 0'],
			'button.btn-sm:nth-child(2)': ['filter_out_and_selling', 'filter_out_and_selling 0'],
		},
		waits: ['#reorder_export button'],
		type: Reorder,
	}),
	figure({
		name: 'the purchase register as a file',
		read: 'stock-reports/purchase-register',
		waits: ['#stock_register_export button'],
		type: Reports,
		answers: TODAY,
		with: { data: { tab: 'register' } },
		open: (page) => page.tab.set('register'),
	}),
	figure({
		name: 'what waits for someone',
		read: 'worklist',
		says: {
			'small.text-muted': ['wl_sub —', 'wl_sub 0'],
			'#wl_area_all': ['wl_all', 'wl_all 0'],
			'#wl_area_stock': ['wl_area_stock', 'wl_area_stock 0'],
		},
		waits: ['#wl_export button'],
		type: WorklistPage,
	}),
	figure({
		name: 'what someone asked for',
		read: 'worklist/mine',
		says: {
			'small.text-muted': ['wl_sub —', 'wl_sub 0'],
			'#wl_area_all': ['wl_all', 'wl_all 0'],
			'#wl_area_stock': ['wl_area_stock', 'wl_area_stock 0'],
		},
		waits: ['#wl_export button'],
		type: WorklistPage,
		open: (page) => page.scope.set('asked'),
	}),
]);
