import { apiIssueCode } from './api-issue';

/**
 * Refusals said the same way on every page of the shop, each by its own words `refused_<code>`: something that was
 * deleted or taken out meanwhile, in another tab or by the shop, a PDF that couldn't be made, or a form that was saved
 * already (`once_…`, which the form itself says). The one notice for a failed call says the others (`ErrorService`).
 * `pnpm check:refusal-words` reads this list.
 */
export const SAID_REFUSALS: ReadonlySet<string> = new Set([
	'address_not_found',
	'cart_line_not_found',
	'customer_not_found',
	'document_too_large',
	'document_too_slow',
	'once_key_missing',
	'once_saved_already',
	'once_saved_already_unnumbered',
	'once_saved_removed',
	'once_still_saving',
	'product_not_found',
	'review_not_found',
	'variant_not_found',
]);

/** The word key of a refusal every page says the same way, by the code of its first issue; null for any other failure. */
export function saidRefusalKey(error: unknown): string | null {
	const code = apiIssueCode(error);
	return SAID_REFUSALS.has(code) ? `refused_${code}` : null;
}
