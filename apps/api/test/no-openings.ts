import { SupplierAdvances } from '../src/purchasing/supplier-advances';

/** The opening balances of a company that has none, for a service built by hand. */
export const NO_OPENINGS = {
	forBusiness: async () => [],
	standingPayables: async () => [],
	fromImports: async () => [],
	unpaid: async () => [],
	settledBy: async () => [],
} as never;

/** What was paid to a supplier ahead, from the vouchers and expense bills a test keeps, and what stood before the books. */
export const paidAheadOf = (
	vouchers: unknown,
	expenseBills: unknown,
	openings: readonly object[] = [],
): SupplierAdvances =>
	new SupplierAdvances(
		vouchers as never,
		expenseBills as never,
		{ forSupplier: async () => [] } as never,
		{ ...(NO_OPENINGS as object), forBusiness: async () => openings } as never,
	);
