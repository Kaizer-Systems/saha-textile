import { rolesOf } from '../ledger/roles';

/** A ledger as the chart holds it: enough to know which input-tax head it carries. */
interface CreditLedger {
	id: string;
	systemKey: string | null;
	roles?: readonly string[];
	active?: boolean;
}

/**
 * Audit V-01 (FY 2025-26 recheck): the input-tax credit the books brought in on their first day, by head, in paise.
 * The opening journal puts the electronic credit ledger's balance on the Input IGST / CGST / SGST ledgers; the first
 * GSTR-3B the books work out must use it before cash (CGST Act s.49, rule 88A), as every later 3B uses the credit
 * the one before carried. A head whose ledgers stand in credit holds no credit to use.
 */
export function openingGstCredit(
	ledgers: readonly CreditLedger[],
	balancesPaise: Readonly<Record<string, number>>,
): { igst: number; cgst: number; sgst: number } {
	const credit = (role: string) =>
		Math.max(
			0,
			ledgers
				.filter((ledger) => ledger.active !== false && rolesOf(ledger).includes(role))
				.reduce((sum, ledger) => sum + (balancesPaise[ledger.id] ?? 0), 0),
		);
	return { igst: credit('input_igst'), cgst: credit('input_cgst'), sgst: credit('input_sgst') };
}
