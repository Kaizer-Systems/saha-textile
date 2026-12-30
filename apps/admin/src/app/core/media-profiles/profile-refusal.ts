import { apiIssues } from '@core/purchasing/purchasing-format';
import { codedRefusalKey } from '@data-access/services/error.service';

/** Why the API refuses a change of an image profile (`ProfileRefusal` in core-domain), each with its own words. */
const PROFILE_REFUSALS: ReadonlySet<string> = new Set([
	'built_in',
	'built_in_name',
	'in_use',
	'keep_shape_fills',
	'fill_for_icons_only',
	'too_large',
	'unknown_family',
]);

/** The word key of a refused save, switch or delete of an image profile; the general one for any other failure. */
export function profileRefusalKey(error: unknown): string {
	const code = apiIssues(error)[0]?.code ?? '';
	if (PROFILE_REFUSALS.has(code)) return `profile_error_${code}`;
	return codedRefusalKey(error) ?? 'profile_error_unknown';
}
