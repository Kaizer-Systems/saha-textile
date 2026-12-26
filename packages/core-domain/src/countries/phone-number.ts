import type { OrderBuyer, PhoneNumber } from '@saha-textile/contracts';

import { splitPhone } from './country-choices';

/** India's calling code, whose numbers have ten digits, mobile and landline alike. */
const INDIA = '91';

/**
 * How a typed phone is brought to its international form: the forms' own `normalisePhone`. It comes from the caller,
 * since the core knows the contracts' shapes and runs none of their code.
 */
export type PhoneNormaliser = (typed: string) => string;

/**
 * A phone typed as text (`98300 12345`, `+44 7700 900123`) as its country's calling code and number, by the two helpers
 * the forms already use: ten digits, or ten after a 0 or 91, are an Indian number (`normalisePhone`), and after a plus
 * the number keeps its own country's code (`splitPhone`). Null when it can't be read as a phone number.
 */
export function phoneNumberFrom(typed: string, normalise: PhoneNormaliser): PhoneNumber | null {
	const written = normalise(typed);
	const split = /^\+\d+$/.test(written) ? splitPhone(written) : null;
	if (!split) return null;
	const { phoneCode, number } = split;
	// An international number has at most 15 digits, its country's code included.
	const readable =
		phoneCode === INDIA ? number.length === 10 : number.length >= 4 && phoneCode.length + number.length <= 15;
	return readable ? { countryCallingCode: phoneCode, number } : null;
}

/**
 * A phone typed as text, as an order's buyer keeps it: the number, or the text as it stands when it can't be read as
 * one. No text is no phone.
 */
export function buyerPhoneFrom(
	typed: string,
	normalise: PhoneNormaliser,
): Pick<OrderBuyer, 'mobile' | 'mobileAsTyped'> {
	const mobile = phoneNumberFrom(typed, normalise);
	return mobile || !typed ? { mobile } : { mobile, mobileAsTyped: typed };
}
