import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { AddonTemplate } from './addon-template';

/**
 * Mounted twice: Products › Add-on templates and Products › Measurements, each with its own See code in
 * `routes/content.routes.ts`. Saving a template is Edit products on the server, under either address.
 */
export default [
	{ path: '', component: AddonTemplate },
	{ path: 'create', data: asks('product.edit'), component: AddonTemplate },
	{ path: 'edit/:code', data: asks('product.edit'), component: AddonTemplate },
] as Routes;
