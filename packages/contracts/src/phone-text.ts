/**
 * A phone number as a person types it. Plain functions that import nothing, so the browser apps can take them too
 * (`values.ts`); the shapes that check a phone are in `address-book.ts` and `store-location.ts`.
 */

/** Bengali digits (০–৯) as English digits, so a PIN code or phone typed on a Bengali keyboard works (BN-3). */
export const toLatinDigits = (value: string): string =>
	value.replace(/[\u09E6-\u09EF]/g, (digit) => String(digit.charCodeAt(0) - 0x09e6));

/**
 * A phone as typed in the admin: Bengali digits become English digits, spaces, dashes and brackets
 * go, a ten-digit Indian number gains +91 and a leading 0 or 91 is folded in.
 */
export const normalisePhone = (value: string): string => {
	const digits = toLatinDigits(value).replace(/[\s\-().]/g, '');
	if (/^\+\d+$/.test(digits)) return digits;
	if (/^0\d{10}$/.test(digits)) return `+91${digits.slice(1)}`;
	if (/^\d{10}$/.test(digits)) return `+91${digits}`;
	if (/^91\d{10}$/.test(digits)) return `+${digits}`;
	return digits;
};
