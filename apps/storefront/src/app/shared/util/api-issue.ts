/** The code of the first problem our API names in a failed call (`{ error: { issues: [{ code }] } }`); '' when it names none. */
export function apiIssueCode(error: unknown): string {
	const body = (error as { error?: { error?: { issues?: { code?: unknown }[] } } } | null)?.error?.error;
	const code = body?.issues?.[0]?.code;
	return typeof code === 'string' ? code : '';
}
