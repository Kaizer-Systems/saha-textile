import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { Category } from './category';
import { EditCategory } from './edit-category/edit-category';

export default [
	{
		path: '',
		component: Category,
	},
	{
		path: 'edit/:id',
		data: asks('category.edit'),
		component: EditCategory,
	},
] as Routes;
