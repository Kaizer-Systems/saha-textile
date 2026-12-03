/**
 * C6 (portal brief 16.4, owner-approved 3 Dec 2026): a few real-looking documents of each collection, shown as
 * "Sample documents" between Used by and Example document. They come from the API sandbox's demo data, exported by
 * `pnpm --filter @saha-textile/api sandbox:samples` (which reads only a database whose name ends in _sandbox and
 * hides secret-looking fields), and are kept beside the catalogue's page as `catalogue/sandbox-samples.json`.
 *
 * The build checks both promises again rather than trusting the file: a file from any other database is refused,
 * and every secret-looking field is hidden once more.
 */

/** The export's file, as `sandbox:samples` writes it. */
export type SampleExport = {
	database: string;
	takenAt: string;
	collections: Record<string, unknown[]>;
};

/** What the catalogue keeps: where the samples came from, and each collection's documents. */
export type SampleSet = {
	database: string;
	takenAt: string;
	byCollection: ReadonlyMap<string, unknown[]>;
};

const SANDBOX_DATABASE = /_sandbox$/;

/** The same field names `hideSecrets` masks in the API's export (apps/api/src/sandbox/sandbox-snapshot-file.ts). */
const SECRET_FIELD =
	/(password|passcode|secret|token|otp|csrf|cipher|encrypted|apikey|privatekey|hash|^pin$|^iv$|authtag)/i;

/** Lists longer than this show their first items and how many more there are, so a document stays readable. */
export const SAMPLE_LIST_SHOWN = 10;

/**
 * A copy for reading: every secret-looking field's value replaced by `[hidden]`, however deep, and each long list cut
 * to its first `SAMPLE_LIST_SHOWN` items with "… and N more" after them.
 */
export function hideSecretFields(value: unknown): unknown {
	if (Array.isArray(value)) {
		const shown = value.slice(0, SAMPLE_LIST_SHOWN).map(hideSecretFields);
		return value.length > SAMPLE_LIST_SHOWN ? [...shown, `… and ${value.length - SAMPLE_LIST_SHOWN} more`] : shown;
	}
	if (!value || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			SECRET_FIELD.test(key) ? '[hidden]' : hideSecretFields(inner),
		]),
	);
}

/** Reads an export: only from a sandbox database, secrets hidden again. */
export function readSampleExport(raw: unknown, file: string): SampleSet {
	const data = raw as Partial<SampleExport> | null;
	if (!data || typeof data.database !== 'string' || typeof data.takenAt !== 'string' || !data.collections) {
		throw new Error(`${file} is not a sandbox:samples export (database, takenAt and collections are needed).`);
	}
	if (!SANDBOX_DATABASE.test(data.database)) {
		throw new Error(
			`${file} was exported from ${data.database}; sample documents come only from a sandbox database (a name ending in _sandbox).`,
		);
	}
	const byCollection = new Map<string, unknown[]>();
	for (const [collection, documents] of Object.entries(data.collections)) {
		if (Array.isArray(documents) && documents.length > 0) {
			byCollection.set(collection, documents.map(hideSecretFields));
		}
	}
	return { database: data.database, takenAt: data.takenAt, byCollection };
}
