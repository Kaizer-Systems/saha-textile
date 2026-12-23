import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateTag } from './create-tag/create-tag';
import { EditTag } from './edit-tag/edit-tag';
import { Tag } from './tag';

export default [
	{
		path: '',
		component: Tag,
	},
	{
		path: 'create',
		data: asks('tag.create'),
		component: CreateTag,
	},
	{
		path: 'edit/:id',
		data: asks('tag.edit'),
		component: EditTag,
	},
] as Routes;
