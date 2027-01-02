import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';

import { SandboxSnapshotFile } from '@saha-textile/contracts';
import type { SandboxSnapshot } from '@saha-textile/core-domain';

/** Collections a snapshot never carries: sessions and counters belong to whoever is using the sandbox now. */
export const SANDBOX_RUNTIME_COLLECTIONS: readonly string[] = [
	'authSessions',
	'authRateLimits',
	'sandboxOutbox',
	'searchOutbox',
	'searchRequestLists',
];

const gzipped = (path: string) => path.endsWith('.gz');

/** The saved demo copy, read and checked (`.json` or `.json.gz`). */
export async function readSnapshotFile(path: string): Promise<SandboxSnapshotFile> {
	const bytes = await readFile(path);
	return SandboxSnapshotFile.parse(JSON.parse((gzipped(path) ? gunzipSync(bytes) : bytes).toString('utf8')));
}

/** Writes a snapshot as JSON, gzipped when the name ends in `.gz`. */
export async function writeSnapshotFile(path: string, snapshot: SandboxSnapshot): Promise<void> {
	const text = `${JSON.stringify(snapshot, null, gzipped(path) ? 0 : '\t')}\n`;
	await writeFile(path, gzipped(path) ? gzipSync(text) : text);
}

/** Field names whose values are secrets or their hashes: masked in sample rows meant for reading. */
const SECRET_FIELD =
	/(password|passcode|secret|token|otp|csrf|cipher|encrypted|apikey|privatekey|hash|^pin$|^iv$|authtag)/i;

/** A copy of a document with every secret-looking field's value replaced by `[hidden]`. */
export function hideSecrets(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(hideSecrets);
	if (!value || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [key, SECRET_FIELD.test(key) ? '[hidden]' : hideSecrets(inner)]),
	);
}
