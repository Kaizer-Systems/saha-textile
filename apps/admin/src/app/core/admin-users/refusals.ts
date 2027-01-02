import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * The refusals of the Users and Roles routes that travel as a stable code in `issues[].code` (the grant rules, the
 * last Administrator, a role still held, an invitation that no longer stands, the staff ID, the locations, an email
 * that already has an account or an invitation, one's own account, a role name already used, the header pill, a PIN
 * that is too easy to guess). Each
 * has its own words, `ur_refused_<code>`, in English and Bengali. Every one is found by its code, never by its
 * sentence.
 */
export const USER_ROLE_REFUSALS = [
	'grant_beyond_own',
	'grant_above_own_level',
	'permission_not_in_use',
	'administrator_role_by_administrator_only',
	'system_role_closed',
	'person_above_you',
	'last_administrator',
	'see_needed_by_extra',
	'role_in_use',
	'invitation_void',
	'staff_id_needs_english_name',
	'staff_id_unavailable',
	'places_beyond_own',
	'works_everywhere_by_administrator_only',
	'location_unknown',
	'home_location_not_worked_at',
	'place_marked_twice',
	// Coded since 23 Dec 2026 (they were matched on the server's English sentence before).
	'account_exists',
	'invite_pending',
	'places_not_yours',
	'own_account',
	'role_key_taken',
	'location_switch_refused',
	// A PIN chosen in Account › Security or on an invitation.
	'pin_shape',
	'pin_repeated',
	'pin_sequential',
	'pin_denylisted',
] as const;

/**
 * The translation key for a refused request, or null when the server's own words should be shown as they came.
 * Reads the first issue the server sent.
 */
export function refusalKey(error: unknown): string | null {
	const first = apiIssues(error)[0];
	if (!first) return null;
	return (USER_ROLE_REFUSALS as readonly string[]).includes(first.code) ? `ur_refused_${first.code}` : null;
}

/** The code of a refused request's first issue; an empty text when the server sent none. */
export function refusalCode(error: unknown): string {
	return apiIssues(error)[0]?.code ?? '';
}
