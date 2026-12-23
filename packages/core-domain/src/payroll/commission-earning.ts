import type { CommissionEarningCounts } from '@saha-textile/contracts';

import type { PayrollSchemes } from './payroll-statutory';

/**
 * The Sales commission earning in payroll (Salesman and commission brief; CA round 4 X1.2). Which parts of payroll it
 * counts in is dated rule data in each payroll-rules version (`earnings.salesCommission`), never decided here; this is
 * the built-in reading a version starts from, X1.2's option (a), until the CA answers.
 */
export const SALES_COMMISSION_COUNTS_2026: CommissionEarningCounts = {
	pfWages: false,
	esi: false,
	bonusWages: false,
	gratuityWages: false,
	halfPayAddBack: true,
	tds: true,
	pt: true,
	source: 'CA round 4 X1.2 (a), our reading until the CA answers: the Code on Wages leaves commission out of wages (PF, ESI, bonus, gratuity) except through the half-of-pay add-back; salary for TDS; inside the gross for professional tax.',
};

const rupee = (paise: number) => Math.round(paise / 100) * 100;

/**
 * Wages for a scheme with the month's commission: the commission itself when the rules count it as wages; else, under
 * the Codes' add-back, never less than half of all the pay (the commission included); else the wages as they were.
 */
export function wagesWithCommission(
	wagesPaise: number,
	totalPayPaise: number,
	commissionPaise: number,
	countsAsWages: boolean,
	halfPayAddBack: boolean,
): number {
	if (commissionPaise <= 0) return wagesPaise;
	if (countsAsWages) return wagesPaise + commissionPaise;
	return halfPayAddBack ? Math.max(wagesPaise, rupee(Math.ceil((totalPayPaise + commissionPaise) / 2))) : wagesPaise;
}

/** The month's gratuity provision on commission, when the rules count it as gratuity wages; nothing otherwise. */
export function commissionGratuityPaise(
	commissionPaise: number,
	counts: CommissionEarningCounts,
	applies: boolean,
	schemes: Pick<PayrollSchemes, 'gratuityDaysPerYear' | 'gratuityMonthDays'>,
): number {
	if (!applies || !counts.gratuityWages || commissionPaise <= 0) return 0;
	return rupee((commissionPaise * schemes.gratuityDaysPerYear) / schemes.gratuityMonthDays / 12);
}
