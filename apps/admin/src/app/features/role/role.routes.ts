import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateRole } from './create-role/create-role';
import { EditRole } from './edit-role/edit-role';
import { RolesList } from './roles-list/roles-list';

export default [
	{
		path: '',
		component: RolesList,
		data: asks('role.index'),
	},
	{
		path: 'create',
		component: CreateRole,
		data: asks('role.create'),
	},
	{
		// Anyone who may see roles opens a role; without "Change roles", and for a built-in role, it is read only.
		path: 'edit/:id',
		component: EditRole,
		data: asks('role.index'),
	},
] as Routes;
