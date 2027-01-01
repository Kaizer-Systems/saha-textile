import { ConflictException } from '@nestjs/common';

/** One issue of a coded refusal, as `HttpExceptionFilter` reads it. */
export interface CodedRefusalIssue {
	path: string;
	message: string;
	code: string;
	params?: Record<string, string | number>;
}

/**
 * The body of a refusal the admin explains in its own words: a save over someone else's newer
 * work, a change only the super admin may make, a rule set still in use.
 *
 * `HttpExceptionFilter` builds the envelope's `code` from the HTTP status and keeps only `issues[]`
 * from an exception's body, so a top-level `{ code: 'stale_revision' }` reaches the browser as
 * `{ code: 'conflict' }` and the screen can only say "That didn't save". The stable code travels as
 * an issue instead, the channel `domainRefusal` (auth) and `mediaRefusal` (media) already use; see
 * `auth/domain-refusal.ts` for the full reasoning. Hand the body to the exception class whose status
 * fits, so the status and `instanceof` checks stay as they are:
 *
 *   throw new ConflictException(codedRefusal('stale_revision', 'Someone else saved this first', 'revision'));
 *
 * `params` are plain values the screen puts into its own words; the filter keeps short strings and
 * numbers only.
 */
export function codedRefusal(
	code: string,
	message: string,
	path = 'request',
	params?: Record<string, string | number>,
): { message: string; issues: CodedRefusalIssue[] } {
	return { message: 'Validation failed', issues: [{ path, message, code, ...(params ? { params } : {}) }] };
}

/**
 * Names for a refusal's sentence, written one after another ("ST-KAT-01, ST-KAT-02"). `HttpExceptionFilter` drops a text
 * over 120 characters, and the sentence would then have a hole: a longer list ends at a whole name, with "…" for the rest.
 */
export function namesInWords(names: readonly string[]): string {
	const all = names.join(', ');
	return all.length <= 120 ? all : `${all.slice(0, all.lastIndexOf(', ', 116))}, …`;
}

/** Who saved the stored copy last, and when, as the stored record says. */
export interface LastSave {
	/** The admin's id from the stored record (`updatedBy`). */
	by: string | null;
	/** Their name as other admins see it; null when the account is unknown or gone. */
	byName: string | null;
	/** ISO time of that save (`updatedAt`). */
	at: string | null;
}

/**
 * A save over someone else's newer work is refused, naming who changed it and when (shipping rules
 * brief, edge cases: "the second save is refused with who changed it and when; nothing is
 * overwritten"). `changedByYou` marks a clash with the same admin's other tab, so the screen can say
 * "You … in another tab" instead of the admin's own name.
 */
export function staleSaveRefusal(message: string, last: LastSave, actor: string | null): ConflictException {
	const params: Record<string, string | number> = {};
	if (last.at) params['changedAt'] = last.at;
	if (last.byName) params['changedBy'] = last.byName.slice(0, 80);
	if (actor && last.by === actor) params['changedByYou'] = 1;
	return new ConflictException(codedRefusal('stale_revision', message, 'revision', params));
}

/**
 * Refuses a form made from an older copy of the record: `expected` is the `updatedAt` of the copy the form was filled
 * from, null when nobody had saved one yet; `stored` is the record's own. Called in the save's own step, with the record
 * as that step reads it: of two saves at the same moment the second one reads what the first one wrote. It says nothing
 * of what the record holds. `pnpm check:forms-carry-copy` keeps the list of the forms that don't send their copy yet.
 */
export function refuseOlderCopy(expected: string | null, stored: string | null): void {
	if (expected !== stored)
		throw new ConflictException(
			codedRefusal('stale_revision', 'Someone else saved this first', 'expectedUpdatedAt'),
		);
}

/**
 * The same for a list put in another order: `expected` is how its rows stood on the page before one was moved, `stored` how
 * the same rows stand now.
 */
export const refuseOlderOrder = (expected: readonly string[], stored: readonly string[]): void =>
	refuseOlderCopy(expected.join(), stored.join());

/** A text in several languages as one value: a language without words is the same as one left out. */
const wordsOf = (text: Readonly<Record<string, string>> = {}): string =>
	JSON.stringify(
		Object.entries(text)
			.filter(([, words]) => words)
			.sort(),
	);

/**
 * The same for a text on a record whose `updatedAt` also moves when nobody changed the text: `read` is the text as the form
 * read it, `stored` the text now.
 */
export const refuseOlderText = (
	read: Readonly<Record<string, string>> | undefined,
	stored: Readonly<Record<string, string>>,
): void => refuseOlderCopy(wordsOf(read), wordsOf(stored));

/** The code of a refusal kept on one row of several, whose words the screen finds by it; `failed` for anything else. */
export const refusalCodeOf = (error: unknown): string =>
	(error as { response?: { issues?: CodedRefusalIssue[] } }).response?.issues?.[0]?.code ?? 'failed';
