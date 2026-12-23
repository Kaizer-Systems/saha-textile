import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { EditPage } from './edit-page/edit-page';
import { Page } from './page';

export default [
	{
		path: '',
		component: Page,
	},
	{
		path: 'edit/:id',
		data: asks('page.edit'),
		component: EditPage,
	},
] as Routes;
