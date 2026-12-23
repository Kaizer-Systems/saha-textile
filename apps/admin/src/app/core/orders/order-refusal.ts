/**
 * A refusal of an order step as the API sends it (`{ error: { issues: [{ code, params }] } }`): its code, which is
 * what the screens' words are found by, and the plain values the server put beside it (a SKU, a permission).
 * A network failure, or a body with no issue, gives an empty code.
 */
export interface OrderRefusal {
	code: string;
	params: Readonly<Record<string, string | number>>;
}

export function orderRefusal(error: unknown): OrderRefusal {
	const outer = (error as { error?: unknown } | null)?.error;
	const wrapped = outer && typeof outer === 'object' ? (outer as { error?: unknown }).error : undefined;
	const body = (wrapped && typeof wrapped === 'object' ? wrapped : outer) as
		{ message?: unknown; issues?: unknown } | null | undefined;
	const first: unknown = Array.isArray(body?.issues) ? body.issues[0] : undefined;
	const issue = first && typeof first === 'object' ? (first as { code?: unknown; params?: unknown }) : null;
	const code = typeof issue?.code === 'string' ? issue.code : typeof body?.message === 'string' ? body.message : '';
	const params: Record<string, string | number> = {};
	if (issue?.params && typeof issue.params === 'object')
		for (const [key, value] of Object.entries(issue.params as Record<string, unknown>))
			if (typeof value === 'string' || typeof value === 'number') params[key] = value;
	return { code, params };
}
