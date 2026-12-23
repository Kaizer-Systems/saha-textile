const CONTROL_CHAR_MAX = 0x1f;
const DELETE_CHAR = 0x7f;

/**
 * Storage keys are composed by us, never supplied by a browser — but they flow through
 * admin-facing code paths, so they are validated at the boundary rather than trusted.
 *
 * A key that escapes its intended prefix (`../`), starts at the bucket root (`/`), or
 * carries control characters would silently write to, read from, or delete the wrong
 * object. Rejecting the shape here means every adapter method inherits the guarantee.
 */
export function assertValidStorageKey(key: string): void {
	if (key.length === 0) {
		throw new Error('storage key must not be empty');
	}
	if (key.length > 1024) {
		throw new Error('storage key must be at most 1024 characters');
	}
	if (key.startsWith('/')) {
		throw new Error('storage key must be relative to the bucket root (no leading "/")');
	}
	if (key.endsWith('/')) {
		throw new Error('storage key must name an object, not a prefix (no trailing "/")');
	}
	if (key.includes('//')) {
		throw new Error('storage key must not contain an empty path segment ("//")');
	}
	if (key.split('/').some((segment) => segment === '.' || segment === '..')) {
		throw new Error('storage key must not contain relative path segments ("." or "..")');
	}
	for (let index = 0; index < key.length; index += 1) {
		const code = key.charCodeAt(index);
		if (code <= CONTROL_CHAR_MAX || code === DELETE_CHAR) {
			throw new Error('storage key must not contain control characters');
		}
	}
}

/**
 * Folders whose files were put there by hand, once, and are read by the outside world for good: `email/` holds the
 * logos every registered email template points at (owner, 22 Dec 2026: "it will stay as a permanent thing for emails
 * to read through, so that that can never be harmed, touched, or moved by any other code changes or logic changes").
 * An approved email template cannot change its picture address, so the app may read these files but never write,
 * overwrite, delete or re-permission them. A new logo goes in by hand under a new name.
 */
export const PERMANENT_PREFIXES: readonly string[] = ['email/'];

/** `assertValidStorageKey`, and refuses every key in a permanent folder: for any call that writes or deletes. */
export function assertWritableStorageKey(key: string): void {
	assertValidStorageKey(key);
	if (PERMANENT_PREFIXES.some((prefix) => key.startsWith(prefix))) {
		throw new Error(
			`storage key "${key}" is in a permanent folder and is never written, changed or deleted by the app`,
		);
	}
}

/**
 * Percent-encodes a key for use in a URL path while preserving its `/` separators.
 *
 * `encodeURIComponent` on the whole key would escape the slashes into `%2F` and produce a
 * URL pointing at a single oddly-named object; encoding nothing would break on the spaces
 * and `#` that real filenames contain. Per-segment encoding is the only correct option.
 */
export function encodeStorageKeyForUrl(key: string): string {
	return key.split('/').map(encodeURIComponent).join('/');
}
