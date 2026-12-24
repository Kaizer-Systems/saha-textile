import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * The place guard's refusals, each with its words: a change at a location the person can only look at (403), and a
 * new record that names no location (400). Any screen's refusal reader asks this first, and the admin's one toast
 * for a failed call asks it too (`ErrorService`), so no screen shows the server's English sentence for them.
 */
const PLACE_REFUSAL_WORDS: Readonly<Record<string, string>> = {
	location_out_of_scope: 'location_problem_location_out_of_scope',
	location_needed: 'location_problem_location_needed',
};

/** A figure of the whole company, refused to someone without every location: the same code, marked `every`. */
const EVERY_LOCATION_WORDS = 'location_problem_every_location_needed';

/** The word key of a failed call the place guard refused, by the code of its first issue; null for anything else. */
export function placeRefusalKey(error: unknown): string | null {
	const issue = apiIssues(error)[0];
	if (issue?.code === 'location_out_of_scope' && issue.params?.['every']) return EVERY_LOCATION_WORDS;
	return PLACE_REFUSAL_WORDS[issue?.code ?? ''] ?? null;
}
