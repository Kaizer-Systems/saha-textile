import { Routes } from '@angular/router';

import { asksEvery } from '@core/guards/permission.guard';

import { AddonTemplate } from './addon-template';

/**
 * Mounted twice: Products › Add-on templates and Products › Measurements, each with its own See code in
 * `routes/content.routes.ts`. A template carries its price, so saving one asks the server for Edit products and
 * Change prices together, under either address (`POST /admin/catalog/addon-templates`); the two form pages ask both.
 */
export default [
	{ path: '', component: AddonTemplate },
	{ path: 'create', data: asksEvery('product.edit', 'product.price'), component: AddonTemplate },
	{ path: 'edit/:code', data: asksEvery('product.edit', 'product.price'), component: AddonTemplate },
] as Routes;
