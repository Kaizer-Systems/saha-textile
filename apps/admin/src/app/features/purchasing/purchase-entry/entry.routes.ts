import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { DifferencesPage } from './differences-page';
import { EntryCheck } from './entry-check';
import { EntryForm } from './entry-form';
import { EntryList } from './entry-list';
import { EntryView } from './entry-view';
import { LabelSheet } from './label-sheet';

/** Purchases › Purchase entries (p01–p13, g01). */
export default [
	{ path: '', component: EntryList },
	{ path: 'create', data: asks('purchase.create'), component: EntryForm },
	{ path: 'labels', component: LabelSheet },
	// Brief 26 B12: bills that differ from our products, for the CA.
	{ path: 'differences', component: DifferencesPage },
	{ path: ':id', component: EntryView },
	{ path: ':id/edit', data: asks('purchase.create'), component: EntryForm },
	{ path: ':id/check', data: asks('purchase.check'), component: EntryCheck },
	{ path: ':id/labels', component: LabelSheet },
] as Routes;
