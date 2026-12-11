import { PAYROLL_RULES_2026 } from './payroll-rules';
import { PAYROLL_SCHEMES_2026 } from './payroll-statutory';
import type { StateRules } from './state-rules';

/**
 * The built-in payroll rules' State sets (owner lock, 12 Dec 2026: State-wise rules are State-keyed rule data, never a
 * State assumed in code): West Bengal's professional tax and labour welfare fund, the figures the built-in rules have
 * always held, from 1 April 2026 (the CA confirms each version). A person working in another State waits for that
 * State's set, added on Settings › Payroll rules.
 */
export const PAYROLL_STATES_2026: readonly StateRules[] = [
	{
		stateCode: '19',
		ptFrequency: 'monthly',
		ptSlabs: PAYROLL_RULES_2026.ptSlabs,
		ptMonths: [],
		ptDueDay: PAYROLL_SCHEMES_2026.ptDueDay,
		lwfEmployeePaise: PAYROLL_SCHEMES_2026.lwfEmployeePaise,
		lwfEmployerPaise: PAYROLL_SCHEMES_2026.lwfEmployerPaise,
		lwfMonths: PAYROLL_SCHEMES_2026.lwfMonths,
		lwfDueDay: PAYROLL_SCHEMES_2026.lwfDueDay,
	},
];
