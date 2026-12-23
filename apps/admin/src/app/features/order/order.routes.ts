import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { OrderCheckout } from './checkout/order-checkout';
import { CreateOrder } from './create-order/create-order';
import { Details } from './details/details';
import { Order } from './order';

export default [
	{
		path: '',
		component: Order,
	},
	{
		path: 'details/:id',
		component: Details,
	},
	{
		path: 'create',
		data: asks('order.create'),
		component: CreateOrder,
	},
	{
		path: 'checkout',
		// The second step of Create order.
		data: asks('order.create'),
		component: OrderCheckout,
	},
] as Routes;
