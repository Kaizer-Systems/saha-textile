import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { ZoneEditor } from './zone-editor';
import { ZoneList } from './zone-list';

/** Customers › Zones (DEC-B2B-ZONES). */
export default [
	{ path: '', component: ZoneList },
	{ path: 'create', data: asks('price_zone.create'), component: ZoneEditor },
	{ path: ':id', component: ZoneEditor },
] as Routes;
