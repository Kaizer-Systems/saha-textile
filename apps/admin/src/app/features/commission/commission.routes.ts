import type { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

/**
 * Settings › Commission rules (Salesman and commission brief, decision S2): the rule sets, a new one, Where commission
 * rules apply with the Sales commission switch, and the rule builder. The statements are under Payroll.
 */
export default [
	{
		path: '',
		pathMatch: 'full',
		loadComponent: () => import('./rule-sets/commission-rule-sets').then((m) => m.CommissionRuleSets),
	},
	{
		path: 'new',
		// Making a rule set needs one of the two that may save one; the other pages take the section's any-of list.
		data: asks(['payroll.edit', 'payroll.post']),
		loadComponent: () => import('./rule-sets/new-commission-rule-set').then((m) => m.NewCommissionRuleSet),
	},
	{
		path: 'where',
		loadComponent: () => import('./where/where-commission-applies').then((m) => m.WhereCommissionApplies),
	},
	{
		path: ':id',
		loadComponent: () => import('./builder/commission-rule-builder').then((m) => m.CommissionRuleBuilder),
	},
] satisfies Routes;
