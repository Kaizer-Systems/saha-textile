import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateFaq } from './create-faq/create-faq';
import { EditFaq } from './edit-faq/edit-faq';
import { Faq } from './faq';

export default [
	{
		path: '',
		component: Faq,
	},
	{
		path: 'create',
		data: asks('faq.create'),
		component: CreateFaq,
	},
	{
		path: 'edit/:id',
		data: asks('faq.edit'),
		component: EditFaq,
	},
] as Routes;
