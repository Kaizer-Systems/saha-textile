import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { Redirect } from './redirect';

export default [
	{ path: '', component: Redirect },
	{ path: 'create', data: asks('product.edit'), component: Redirect },
	{ path: 'edit/:source', data: asks('product.edit'), component: Redirect },
] as Routes;
