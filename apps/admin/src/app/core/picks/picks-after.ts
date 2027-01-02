/**
 * What is chosen after a person used a picker: every pick stays in its place unless the person took it out, and a new
 * one goes to the end. The picker reports only entries it has a row for, so what it doesn't report counts as taken out
 * only when it had been `listed` there.
 */
export function picksAfter(chosen: readonly string[], listed: readonly string[], reported: unknown): string[] {
	const now = new Set((Array.isArray(reported) ? reported : []).map(String));
	const offered = new Set(listed);
	const stay = chosen.filter((id) => now.has(id) || !offered.has(id));
	return [...stay, ...[...now].filter((id) => !chosen.includes(id))];
}

/** Whether two lists name the same picks in the same order. */
export const samePicks = (one: readonly string[], other: readonly string[]): boolean =>
	one.length === other.length && one.every((id, at) => id === other[at]);
