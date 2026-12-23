import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { OrderForm } from './order-form';
import { OrderList } from './order-list';
import { OrderView } from './order-view';

/** Purchases › Purchase orders (po01–po05). */
export default [
	{ path: '', component: OrderList },
	{ path: 'create', data: asks('purchase_order.create'), component: OrderForm },
	{ path: ':id', component: OrderView },
	{ path: ':id/edit', data: asks('purchase_order.create'), component: OrderForm },
] as Routes;
