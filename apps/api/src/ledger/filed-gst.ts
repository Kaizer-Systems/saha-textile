import { GST_RETURN_LOCKS, filingMonths, type GstReturnFiling } from '@saha-textile/contracts';
import type { FiledGstMonth } from '@saha-textile/core-domain';

/** Every month each filed return covers, with the sides of the books it shuts (contracts `GST_RETURN_LOCKS`). */
export const filedGstMonths = (filings: readonly GstReturnFiling[]): FiledGstMonth[] =>
	filings.flatMap((f) =>
		filingMonths(f).map((month) => ({
			gstRegistrationId: f.gstRegistrationId,
			month,
			parts: GST_RETURN_LOCKS[f.returnType],
		})),
	);
