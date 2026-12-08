import type { Routes } from '@angular/router';

import { InsBuilderPage } from './builder/builder-page';
import { InsightsPage } from './insights-page';

/** Admin › Insights (Business Insights brief): the tabs, and the chart builder. */
export default [
	{ path: '', component: InsightsPage },
	{ path: 'builder', component: InsBuilderPage },
	{ path: ':tab', component: InsightsPage },
] as Routes;
