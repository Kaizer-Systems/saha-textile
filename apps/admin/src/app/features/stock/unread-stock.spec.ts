// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { TransfersListPage } from '@features/transfers/transfers-list';
import { WorklistPage } from '@features/worklist/worklist-page';
import { list, record, saysGoneOnlyWhenGone, saysNoneOnlyWhenRead } from '@shared/ui/read-failed/read-failed.testing';

import { Approvals } from './approvals';
import { CountList } from './count-list';
import { Held } from './held';
import { Reports } from './reports';
import { StockItem } from './stock-item';
import { StockList } from './stock-list';

/** "Nothing held" and "nothing waiting" are said of the stock only after an answer. */
saysNoneOnlyWhenRead([
	list({ name: 'the stock', read: 'stock', none: 'no_records_found', type: StockList }),
	list({ name: 'the pieces held', read: 'stock/held', none: 'nothing_held', type: Held }),
	list({ name: 'the changes to approve', read: 'stock/approvals', none: 'nothing_waiting', type: Approvals }),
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
