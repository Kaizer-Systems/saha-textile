/** The first problem our API names in a failed call: its code, '' when it names none, and the values its words need. */
export interface ApiIssue {
	code: string;
	params: Readonly<Record<string, string | number>>;
}

/** The first problem of a failed call (`{ error: { issues: [{ code, params }] } }`). */
export function apiIssue(error: unknown): ApiIssue {
	const body = (
		error as { error?: { error?: { issues?: { code?: unknown; params?: ApiIssue['params'] }[] } } } | null
	)?.error?.error;
	const issue = body?.issues?.[0];
	return { code: typeof issue?.code === 'string' ? issue.code : '', params: issue?.params ?? {} };
}

/** The code of the first problem our API names in a failed call; '' when it names none. */
export const apiIssueCode = (error: unknown): string => apiIssue(error).code;
