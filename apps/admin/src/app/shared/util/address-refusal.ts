import { countryName } from './country-names';
import { type RefusedPart, refusedParts } from './said-refusals';

import type { TranslocoService } from '@jsverse/transloco';
import type { AddressProblem } from '@saha-textile/contracts';

type Words = Pick<TranslocoService, 'translate' | 'getActiveLang'>;

/** What the address forms call each box of an address; the postal code is called what its country calls it. */
const BOXES = {
	altMobile: 'addr_alt_mobile',
	city: 'addr_city',
	countryCode: 'addr_country',
	fullName: 'addr_full_name',
	label: 'ord_name_this_address',
	landmark: 'addr_landmark',
	line1: 'addr_line1',
	line2: 'addr_line2',
	mobile: 'addr_mobile',
	postalCode: 'addr_postal_postal',
	state: 'addr_sub_state',
	subdivisionCode: 'addr_sub_state',
} as const;

export type AddressBox = keyof typeof BOXES;

/** Why an address is refused: the API's reasons (`AddressProblem`), and the codes of its request check. */
const REASONS: Readonly<
	Record<AddressProblem | 'calling_code_shape' | 'english_letters_only' | 'phone_digits', string>
> = {
	alt_mobile_invalid: 'addr_problem_number',
	calling_code_shape: 'addr_problem_number',
	country_not_offered: 'country_not_offered',
	english_letters_only: 'addr_problem_english_letters',
	mobile_india_ten_digits: 'addr_mobile_india',
	mobile_invalid: 'addr_problem_number',
	phone_digits: 'addr_problem_number',
	pin_state_mismatch: 'addr_problem_pin_of_another_state',
	pin_unknown: 'ord_pin_unknown',
	postal_code_required: 'addr_problem_postal_code_needed',
	postal_code_shape: 'addr_problem_postal_code_shape',
	state_not_in_country: 'addr_problem_state_of_another_country',
	state_required: 'addr_problem_state_needed',
	unknown_country: 'cno_error_unknown_country',
};

/** One box of an address a refusal names, and why. */
export interface RefusedBox extends Omit<RefusedPart, 'path'> {
	box: AddressBox;
}

/** The address a refusal is about, as far as the page knows it: a PIN code and an Indian number have words of their own. */
export interface TypedAddress {
	country?: string;
	countryCode?: string;
	altMobile?: { countryCallingCode: string } | null;
}

/** What a country calls its postal code: PIN code in India, Postcode in the UK, ZIP code in the US. */
export function postalLabelKeyFor(country: string | undefined): string {
	const own: Readonly<Record<string, string>> = { IN: 'pin', India: 'pin', GB: 'postcode', US: 'zip' };
	return `addr_postal_${own[country ?? ''] ?? 'postal'}`;
}

const countryOf = (typed: TypedAddress): string | undefined => typed.countryCode ?? typed.country;
const isBox = (step: string): step is AddressBox => Object.hasOwn(BOXES, step);
const hasWords = (code: string): code is keyof typeof REASONS => Object.hasOwn(REASONS, code);

/** The boxes of an address these parts name, by the last step of their path that is one (`addresses.1.mobile.number`). */
export function refusedBoxes(parts: readonly RefusedPart[]): RefusedBox[] {
	return parts.flatMap(({ path, ...why }) => {
		const box = path.filter(isBox).at(-1);
		return box ? [{ ...why, box }] : [];
	});
}

/** The boxes of an address a failed call was refused for; empty when it failed for anything else. */
export function refusedAddress(error: unknown): RefusedBox[] {
	const boxes = refusedBoxes(refusedParts(error));
	return boxes.some(({ code }) => hasWords(code)) ? boxes : [];
}

/** Why a box was refused, as its form says it under the box; null for a reason that has no words. */
export function addressReason({ code, params }: RefusedBox, typed: TypedAddress, transloco: Words): string | null {
	if (!hasWords(code)) return null;
	if (code === 'postal_code_shape' && countryOf(typed) === 'IN') return transloco.translate('pin_code_six_digits');
	if (code === 'alt_mobile_invalid' && typed.altMobile?.countryCallingCode === '91')
		return transloco.translate(REASONS.mobile_india_ten_digits);
	// Only a country the shop doesn't offer is named in its words, and its refusal says which.
	const named = params['countryCode'];
	const country = named ? countryName(String(named), transloco.getActiveLang()) : '';
	return transloco.translate(REASONS[code], { country });
}

/** A refused box away from its form: "PIN code: India Post doesn’t list this PIN code." */
export function addressProblem(refused: RefusedBox, typed: TypedAddress, transloco: Words): string {
	const country = countryOf(typed) ?? (refused.code.startsWith('pin_') ? 'IN' : undefined);
	const box = transloco.translate(refused.box === 'postalCode' ? postalLabelKeyFor(country) : BOXES[refused.box]);
	const reason = addressReason(refused, typed, transloco);
	return reason ? `${box}: ${reason}` : `${transloco.translate('cust_address_not_saved')}: ${box}`;
}

/** Everything a failed call says of an address, in one line; null when it failed for anything else. */
export function addressRefusalWords(error: unknown, transloco: Words): string | null {
	const said = refusedAddress(error).map((refused) => addressProblem(refused, {}, transloco));
	return said.join(' · ') || null;
}
