import { z } from 'zod';

import { SetOffBillKind } from './business';
import { Id, PriceINR } from './common';
import { IsoDate, SupplierMsme } from './purchasing';
import { CashPaidOverLimitQuery } from './reports';

/**
 * The time the law gives to pay a micro or small supplier (MSMED Act 2006, section 15). Everything here is worked out
 * when it is read, from the supplier's registration, the day its goods or service were taken and the dated rules of
 * RS-MSME: nothing of it is stored, so a corrected registration or rule shows at once.
 */
export const PayByLaw = z.object({
	/** The last day: the bill is to be paid on it or before. */
	on: IsoDate,
	/** The day the goods or the service were taken, which the days are counted from. */
	acceptedOn: IsoDate,
	days: z.number().int().positive(),
	/** Why so many days: nothing is agreed in writing; the days agreed; or the law's most, as more were agreed. */
	basis: z.enum(['none_agreed', 'agreed', 'most_allowed']),
	/** `near`: within a few days of the last one, or on it. `late`: past it. */
	state: z.enum(['open', 'near', 'late']),
	daysLate: z.number().int().nonnegative(),
});
export type PayByLaw = z.infer<typeof PayByLaw>;

/** Whether the time limit covers a supplier, and if not, why. */
export const PayByLawCover = z.enum(['covered', 'not_asked', 'not_registered', 'size', 'activity']);
export type PayByLawCover = z.infer<typeof PayByLawCover>;

/** One unpaid bill of a small supplier, with its last day. */
export const PayByLawPaper = PayByLaw.extend({
	kind: SetOffBillKind,
	id: Id,
	number: z.string().nullable(),
	billNumber: z.string(),
	leftINR: PriceINR,
});
export type PayByLawPaper = z.infer<typeof PayByLawPaper>;

/** What a supplier's page, its bills and the payment pop-up say of the time limit: its unpaid bills, the first due first. */
export const SupplierPayByLaw = z.object({
	cover: PayByLawCover,
	papers: z.array(PayByLawPaper),
	/** Past its last day, of what is unpaid. */
	lateINR: PriceINR,
});
export type SupplierPayByLaw = z.infer<typeof SupplierPayByLaw>;

/** The books year it is read for, named as Close the year names it ("2026-27"). */
export const SmallSupplierDuesQuery = CashPaidOverLimitQuery;
export type SmallSupplierDuesQuery = z.infer<typeof SmallSupplierDuesQuery>;

/**
 * What was unpaid to micro and small suppliers at the end of a books year, for the CA (today, while the year runs): each
 * bill with its last legal day. What is past it is deducted from income only in the year it is paid (`incomeTax`, the
 * rule in force on the year's last day), and an audited buyer states it in its yearly accounts (MSMED Act 2006, s.22).
 */
export const SmallSupplierDues = z.object({
	year: z.string(),
	asAt: IsoDate,
	rows: z.array(
		PayByLawPaper.omit({ state: true }).extend({
			supplierId: Id,
			supplierName: z.string(),
			msme: SupplierMsme,
			totalINR: PriceINR,
			/** Unpaid when its last day was over; `daysLate` is counted to `asAt`. */
			late: z.boolean(),
		}),
	),
	totals: z.object({ lateINR: PriceINR, withinINR: PriceINR }),
	incomeTax: z.object({ name: z.string(), code: z.string(), source: z.string() }).nullable(),
	/** Suppliers owed money on that day whose registration nobody has asked about: their bills may belong here too. */
	notAsked: z.array(z.object({ supplierId: Id, supplierName: z.string(), leftINR: PriceINR })),
});
export type SmallSupplierDues = z.infer<typeof SmallSupplierDues>;
