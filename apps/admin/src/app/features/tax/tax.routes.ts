import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateTax } from './create-tax/create-tax';
import { EditTax } from './edit-tax/edit-tax';
import { Tax } from './tax';

export default [
	{
		path: '',
		component: Tax,
	},
	{
		path: 'create',
		data: asks('tax.create'),
		component: CreateTax,
	},
	{
		path: 'edit/:id',
		data: asks('tax.edit'),
		component: EditTax,
	},
] as Routes;
