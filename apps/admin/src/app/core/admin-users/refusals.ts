import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * The refusals of the Users and Roles routes that travel as a stable code in `issues[].code` (the grant rules, the
 * last Administrator, a role still held, an invitation that no longer stands, the staff ID and the locations). Each
 * has its own words, `ur_refused_<code>`, in English and Bengali.
 */
export const USER_ROLE_REFUSALS = [
	'grant_beyond_own',
	'grant_above_own_level',
	'permission_not_in_use',
	'administrator_role_by_administrator_only',
	'system_role_closed',
	'person_above_you',
	'last_administrator',
	'role_in_use',
	'invitation_void',
	'staff_id_needs_english_name',
	'staff_id_unavailable',
	'places_beyond_own',
	'works_everywhere_by_administrator_only',
	'location_unknown',
	'home_location_not_worked_at',
	'place_marked_twice',
] as const;

/**
 * Four refusals the server words without a code. They are matched on the server's own sentence, so each still reads
 * in the reader's language; a sentence the server changes falls back to the server's words.
 */
const UNCODED: Readonly<Record<string, string>> = {
	'An account already exists for that address': 'ur_refused_account_exists',
	'An invitation is already pending for that address': 'ur_refused_invite_pending',
	'You cannot disable your own account': 'ur_refused_own_account',
	'You may not set where people work': 'ur_refused_places_not_yours',
};

/**
 * The translation key for a refused request, or null when the server's own words should be shown as they came.
 * Reads the first issue the server sent.
 */
export function refusalKey(error: unknown): string | null {
	const first = apiIssues(error)[0];
	if (!first) return null;
	if ((USER_ROLE_REFUSALS as readonly string[]).includes(first.code)) return `ur_refused_${first.code}`;
	return UNCODED[first.code] ?? UNCODED[first.message] ?? null;
}
