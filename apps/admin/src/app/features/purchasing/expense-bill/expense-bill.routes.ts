import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { ExpenseBillFormPage } from './bill-form';
import { ExpenseBillListPage } from './bill-list';

/**
 * Purchases › Expense bills (brief 25 EB1). The list and a bill open with See the books or Enter expense bills (the
 * section's default in `routes/content.routes.ts`); a new bill asks Enter expense bills, what the server asks to save
 * one since 23 Dec 2026.
 */
export default [
	{ path: '', component: ExpenseBillListPage },
	{ path: 'create', data: asks('expense_bill.create'), component: ExpenseBillFormPage },
	{ path: ':id', component: ExpenseBillFormPage },
] as Routes;
