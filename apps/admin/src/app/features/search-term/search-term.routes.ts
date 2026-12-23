import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateSearchTerm } from './create-search-term/create-search-term';
import { EditSearchTerm } from './edit-search-term/edit-search-term';
import { SearchTermList } from './search-term';

export default [
	{ path: '', component: SearchTermList },
	{ path: 'create', data: asks('search_term.create'), component: CreateSearchTerm },
	{ path: 'edit/:id', data: asks('search_term.edit'), component: EditSearchTerm },
] as Routes;
