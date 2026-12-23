import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { ExpenseBillFormPage } from './bill-form';
import { ExpenseBillListPage } from './bill-list';

/** Purchases › Expense bills (brief 25 EB1). A new bill asks what the server asks to save one today. */
export default [
	{ path: '', component: ExpenseBillListPage },
	{ path: 'create', data: asks('accounts.edit'), component: ExpenseBillFormPage },
	{ path: ':id', component: ExpenseBillFormPage },
] as Routes;
