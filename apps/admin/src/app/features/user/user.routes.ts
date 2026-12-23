import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateAdminUser } from './create-user/create-user';
import { EditAdminUser } from './edit-user/edit-user';
import { People } from './people/people';
import { PersonAccess } from './person-access/person-access';

export default [
	{
		path: '',
		component: People,
		data: asks('admin_user.index'),
	},
	{
		// Sending an invitation also needs "Give a role or extra permissions"; the page says so and keeps Send off.
		path: 'create',
		component: CreateAdminUser,
		data: asks('admin_user.create'),
	},
	{
		// Any one of the permissions that change something about a person opens their page; each part of it is
		// open or closed by its own permission.
		path: 'edit/:id',
		component: EditAdminUser,
		data: asks(['admin_user.update', 'admin_user_role.assign', 'admin_user_role.revoke', 'location.edit']),
	},
	{
		// Everything one person can do, read only.
		path: 'access/:id',
		component: PersonAccess,
		data: asks('admin_user.index'),
	},
] as Routes;
