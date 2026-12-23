import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { AdjustmentPage } from './adjustment-page';
import { Approvals } from './approvals';
import { Held } from './held';
import { Reorder } from './reorder';
import { Reports } from './reports';
import { StockItem } from './stock-item';
import { StockList } from './stock-list';

/** Stock (i01–i06): all stock, one item's history and cost layers, held stock, approvals, an adjustment (E3). */
export default [
	{ path: '', component: StockList },
	{ path: 'items/:id', component: StockItem },
	{ path: 'held', component: Held },
	{ path: 'approvals', data: asks('stock.approve'), component: Approvals },
	{ path: 'adjustments/:id', component: AdjustmentPage },
	{ path: 'reorder', data: asks('stock_report.index'), component: Reorder },
	{ path: 'reports', data: asks('stock_report.index'), component: Reports },
	{ path: 'movements', component: Reports, data: { tab: 'movements', ...asks('stock_report.index') } },
] as Routes;
