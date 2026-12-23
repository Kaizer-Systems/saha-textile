import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { SupplierForm } from './supplier-form';
import { SupplierList } from './supplier-list';
import { SupplierPage } from './supplier-page';

/** Purchases › Suppliers (s01–s03). */
export default [
	{ path: '', component: SupplierList },
	{ path: 'create', data: asks('supplier.create'), component: SupplierForm },
	{ path: ':id', component: SupplierPage },
	{ path: ':id/edit', data: asks('supplier.edit'), component: SupplierForm },
] as Routes;
