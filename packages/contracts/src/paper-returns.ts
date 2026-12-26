import { z } from 'zod';

import { YearMonth } from './ledger';

/**
 * The month of the return that takes a paper whose own month's return was closed when the paper was issued. A return's
 * month is the one it is filed under: a quarterly filer's is the quarter's last month. `none`: the law's last day for
 * putting an omission right had passed, so no return takes it. Absent, as on every ordinary paper: the return of the
 * paper's own day.
 */
export const PaperReturnMonth = z.union([YearMonth, z.literal('none')]);
export type PaperReturnMonth = z.infer<typeof PaperReturnMonth>;

/**
 * The returns a paper entered late goes into. Copied values, kept as issued on purpose: worked out from the GSTIN's
 * returns in the transaction that issues the paper, and a filing taken back afterwards never moves the paper.
 */
export const PaperReturnMonths = z.object({
	/** GSTR-1 and its table 13. */
	reportedIn: PaperReturnMonth.optional(),
	/** GSTR-3B; a composition GSTIN's CMP-08. */
	taxIn: PaperReturnMonth.optional(),
});
export type PaperReturnMonths = z.infer<typeof PaperReturnMonths>;
