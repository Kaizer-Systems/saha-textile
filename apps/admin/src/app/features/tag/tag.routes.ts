import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { ProductTagForm } from './product-tag-form/product-tag-form';
import { ProductTags } from './product-tags/product-tags';

export default [
	{
		path: '',
		component: ProductTags,
	},
	{
		path: 'create',
		data: asks('tag.create'),
		component: ProductTagForm,
	},
	{
		path: 'edit/:id',
		data: asks('tag.edit'),
		component: ProductTagForm,
	},
] as Routes;
