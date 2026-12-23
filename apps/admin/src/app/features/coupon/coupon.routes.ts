import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CouponBuilder } from './coupon-builder';
import { CouponList } from './coupon-list';

/**
 * Products › Coupons (orders and checkout brief cp01–cp05): the list and the builder on the real
 * coupon API. The theme's demo list and form (`coupon.ts`, `create-coupon`, `edit-coupon`,
 * `form-coupon`) are no longer routed and wait on the end-of-project cleanup list (OC8).
 */
export default [
	{ path: '', component: CouponList },
	{ path: 'create', data: asks('coupon.create'), component: CouponBuilder },
	{ path: 'edit/:id', data: asks('coupon.edit'), component: CouponBuilder },
] as Routes;
