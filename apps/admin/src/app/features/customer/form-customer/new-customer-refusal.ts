import { countryName } from '@shared/util/country-names';
import { type RefusedPart, refusedParts } from '@shared/util/said-refusals';

import { type CustomerAddressRow, postalLabelKeyOf } from './customer-address-popup';

import type { TranslocoService } from '@jsverse/transloco';

type Words = Pick<TranslocoService, 'translate' | 'getActiveLang'>;

/** What the address pop-up calls each box of an address; the postal code is called what its country calls it. */
const BOXES: Readonly<Record<string, string>> = {
	altMobile: 'addr_alt_mobile',
	city: 'addr_city',
	countryCode: 'addr_country',
	fullName: 'addr_full_name',
	label: 'ord_name_this_address',
	landmark: 'addr_landmark',
	line1: 'addr_line1',
	line2: 'addr_line2',
	mobile: 'addr_mobile',
	state: 'addr_sub_state',
	subdivisionCode: 'addr_sub_state',
};

/** The reasons the admin has words for; of any other only the box is named. */
const REASONS: Readonly<Record<string, string>> = {
	country_not_offered: 'country_not_offered',
	mobile_india_ten_digits: 'addr_mobile_india',
	pin_unknown: 'ord_pin_unknown',
};

function addressWords({ path, code, params }: RefusedPart, row: CustomerAddressRow, transloco: Words): string {
	const box = transloco.translate(BOXES[String(path[2])] ?? postalLabelKeyOf(row));
	const reason = REASONS[code];
	if (!reason) return `${transloco.translate('cust_address_not_saved')}: ${box}`;
	const country = countryName(String(params['countryCode'] ?? row.country), transloco.getActiveLang());
	return `${box}: ${transloco.translate(reason, { country })}`;
}

/** Why a new customer was not saved: the notice, and the words for each box (`email`) or address (its row's id) it names. */
export interface NewCustomerRefusal {
	notice: string;
	at: Readonly<Record<string, readonly string[]>>;
}

/**
 * `rows`: the addresses as they were sent, for a refusal names one by its place in the list (`addresses.1.postalCode`).
 * `said`: the refusal as every page says it, for anything else.
 */
export function newCustomerRefusal(
	error: unknown,
	rows: readonly CustomerAddressRow[],
	transloco: Words,
	said: string,
): NewCustomerRefusal {
	const parts = refusedParts(error);
	const [field] = parts[0]?.path ?? [];
	if (field !== 'addresses') return { notice: said, at: field ? { [field]: [said] } : {} };
	const wrongIn = (index: number) => parts.filter(({ path }) => path[1] === String(index));
	return {
		notice: transloco.translate('cust_address_not_saved'),
		at: Object.fromEntries(
			rows.map((row, index) => [row.id, wrongIn(index).map((part) => addressWords(part, row, transloco))]),
		),
	};
}
