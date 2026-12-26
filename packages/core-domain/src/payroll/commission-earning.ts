import type { CommissionEarningCounts } from '@saha-textile/contracts';

import type { PayrollSchemes } from './payroll-statutory';
import type { AddedLineKind } from './payslip-edits';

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

/**
 * A payroll row's gross as one scheme reads it, with its Sales commission counted the way the payroll rules of its
 * month say (kept on the row): what TDS is salary on, what professional tax is worked on, and the wages ESI was
 * contributed on. The statutory files and the year's tax read these, so the wages a return shows are the wages its
 * contribution was worked on. A row with no commission reads as its gross. An allowance added to a payslip as exempt is
 * no salary for TDS.
 */
export function grossFor(
	scheme: 'tds' | 'pt' | 'esi',
	row: {
		grossPaise: number;
		commission?: { earnedPaise: number; counts: CommissionEarningCounts };
		edits?: { added: readonly { kind: AddedLineKind; paise: number }[] };
	},
): number {
	const exempt = (row.edits?.added ?? []).filter((l) => scheme === 'tds' && l.kind === 'exempt');
	const grossPaise = row.grossPaise - exempt.reduce((sum, l) => sum + l.paise, 0);
	const earned = row.commission?.earnedPaise ?? 0;
	if (!row.commission || earned <= 0 || row.commission.counts[scheme]) return grossPaise;
	const without = grossPaise - earned;
	// ESI: left out of the wages, except that wages are never under half of all the pay.
	return scheme === 'esi'
		? wagesWithCommission(without, without, earned, false, row.commission.counts.halfPayAddBack)
		: without;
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
