import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateCustomer } from './create-customer/create-customer';
import { Customer } from './customer';
import { EditCustomer } from './edit-customer/edit-customer';

export default [
	{
		path: '',
		component: Customer,
	},
	{
		path: 'create',
		data: asks('customer.create'),
		component: CreateCustomer,
	},
	{
		path: 'edit/:id',
		data: asks('customer.update'),
		component: EditCustomer,
	},
] as Routes;
