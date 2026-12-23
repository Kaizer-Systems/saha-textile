import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { ReturnForm } from './return-form';
import { ReturnList } from './return-list';
import { ReturnView } from './return-view';

/** Purchases › Purchase returns (r01–r04). */
export default [
	{ path: '', component: ReturnList },
	{ path: 'create', data: asks('purchase_return.create'), component: ReturnForm },
	{ path: ':id', component: ReturnView },
	{ path: ':id/edit', data: asks('purchase_return.create'), component: ReturnForm },
] as Routes;
