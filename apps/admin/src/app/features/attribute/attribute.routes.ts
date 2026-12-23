import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { Attribute } from './attribute';
import { CreateAttribute } from './create-attribute/create-attribute';
import { EditAttribute } from './edit-attribute/edit-attribute';

export default [
	{
		path: '',
		component: Attribute,
	},
	{
		path: 'create',
		data: asks('attribute.create'),
		component: CreateAttribute,
	},
	{
		path: 'edit/:id',
		data: asks('attribute.edit'),
		component: EditAttribute,
	},
] as Routes;
