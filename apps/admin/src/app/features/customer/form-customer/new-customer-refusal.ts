import { type RefusedBox, refusedRows } from '@shared/util/address-refusal';
import { refusedField } from '@shared/util/said-refusals';

import type { TranslocoService } from '@jsverse/transloco';

/** Why a new customer was not saved: the notice, the words for each box of the form (`email`), and the refused boxes of each address, by its row's id. */
export interface NewCustomerRefusal {
	notice: string;
	at: Readonly<Record<string, string>>;
	addresses: Readonly<Record<string, readonly RefusedBox[]>>;
}

/**
 * `rows`: the addresses as they were sent, for a refusal names one by its place in the list (`addresses.1.postalCode`).
 * `said`: the refusal as every page says it, for anything else.
 */
export function newCustomerRefusal(
	error: unknown,
	rows: readonly { id: string }[],
	transloco: Pick<TranslocoService, 'translate'>,
	said: string,
): NewCustomerRefusal {
	const addresses = refusedRows(error, rows);
	if (addresses) return { notice: transloco.translate('cust_address_not_saved'), at: {}, addresses };
	const field = refusedField(error);
	return { notice: said, at: field ? { [field]: said } : {}, addresses: {} };
}
