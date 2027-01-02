/**
 * The wage ceiling of the Employees' Provident Fund as dated law data (owner lock 12 Dec 2026: a law change is a data
 * change). A new ceiling is a new entry with its own first day and source, never a figure put over an older one: a month
 * before that day keeps the ceiling it had. Payroll's built-in rules take a version from each entry
 * (`builtInVersions` in the API), and nothing else holds these figures.
 */
export interface PfWageCeiling {
	/** The first day it is in force. */
	from: string;
	/** The most of a month's wages the 12% is worked on (paise). */
	pfWageCapPaise: number;
	/** The most of the employer's share that goes to the pension scheme: 8.33% of the ceiling, to the nearest rupee. */
	epsCapPaise: number;
	/** Where it comes from; the version's note, so a person reads it on Settings › Payroll rules. */
	source: string;
}

/** ₹25,000 a month from 17 September 2026, notified under s.2(89) of the Code on Social Security 2020. */
export const PF_CEILING_SEPT_2026: PfWageCeiling = {
	from: '2026-09-17',
	pfWageCapPaise: 25_000_00,
	epsCapPaise: 2_083_00,
	source: 'PF wage ceiling ₹25,000: S.O. 5109(E) of 17 Sep 2026, Gazette of India. September in two parts and the pension share ₹2,083: EPFO’s questions and answers, https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/EPFO_Wage_Ceiling_FAQs.pdf (read 26 Dec 2026)',
};

/** Every ceiling since payroll's first built-in rules, oldest first. */
export const PF_WAGE_CEILINGS: readonly PfWageCeiling[] = [PF_CEILING_SEPT_2026];
