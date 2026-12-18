import type { Routes } from '@angular/router';

import { InsBuilderPage } from './builder/builder-page';
import { InsightsPage } from './insights-page';

/** Admin › Insights (Business Insights brief): the tabs, and the chart builder. */
export default [
	// /insights opens the Overview at its own address, so the menu marks it (dates in the query carry over).
	{ path: '', pathMatch: 'full', redirectTo: 'overview' },
	{ path: 'builder', component: InsBuilderPage },
	{ path: ':tab', component: InsightsPage },
] as Routes;
