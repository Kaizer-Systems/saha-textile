import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateCurrency } from './create-currency/create-currency';
import { Currency } from './currency';
import { EditCurrency } from './edit-currency/edit-currency';

export default [
	{
		path: '',
		component: Currency,
	},
	{
		path: 'create',
		// The older add form: its own code, which is not in use.
		data: asks('currency.create'),
		component: CreateCurrency,
	},
	{
		path: 'edit/:id',
		data: asks('currency.edit'),
		component: EditCurrency,
	},
] as Routes;
