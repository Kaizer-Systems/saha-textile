import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { EditEvent } from './edit-event';
import { Events } from './events';

export default [
	{ path: '', component: Events },
	{ path: 'create/:type', data: asks('event.create'), component: EditEvent },
	{ path: 'edit/:id', data: asks('event.edit'), component: EditEvent },
] as Routes;
