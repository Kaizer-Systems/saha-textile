import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * The shop's own files (its settings files and dictionaries under `/assets/`), read from this server's disk when a
 * page is drawn on the server, instead of being fetched from the site's public address (droplet brief, round 2
 * point 5, approved by the owner in message 10). In production that fetch went out through Cloudflare and back for
 * every page drawn, and it failed outright wherever the address did not answer (on this Mac the address says https
 * while the built shop answers http). Browsers keep loading the files from the site as before.
 */

/**
 * The shop's public folder: beside the built server (`dist/analog/public`, `/app/public` in the image), else the
 * project's own `public/` folder, which the development server serves. Null when neither has an `assets` folder.
 */
export function publicFolder(entry = process.argv[1], cwd = process.cwd()): string | null {
	const candidates = [entry ? join(dirname(entry), '..', 'public') : '', join(cwd, 'public')];
	return candidates.find((folder) => folder !== '' && existsSync(join(folder, 'assets'))) ?? null;
}

/** Whether `url` is on the shop's own site (`siteUrl`'s origin). A relative address is on the shop's own site. */
export function isOwnAddress(url: string, siteUrl: string): boolean {
	if (!URL.canParse(siteUrl) || !URL.canParse(url, siteUrl)) return false;
	return new URL(url, siteUrl).origin === new URL(siteUrl).origin;
}

/** A file the server reads from disk: under `/assets/`, in plain letters, digits, dots, dashes and slashes. */
const OWN_FILE = /^\/assets\/[A-Za-z0-9._/-]+$/;

/**
 * The path of a file on the shop's own site that the server reads from disk, such as `/assets/data/setting.json`, or
 * null for any other address. The address is normalised first (the URL parser resolves `.` and `..`, escaped or not),
 * so nothing can leave `/assets/`; any other escaped character is refused rather than decoded.
 */
export function ownFilePath(url: string, siteUrl: string): string | null {
	if (!isOwnAddress(url, siteUrl)) return null;
	const { pathname } = new URL(url, siteUrl);
	return OWN_FILE.test(pathname) ? pathname : null;
}

/** The bytes of a file in the public folder, or null when there is no such file (or no public folder). */
export async function readOwnFile(path: string, folder = publicFolder()): Promise<Buffer | null> {
	if (!folder) return null;
	const root = resolve(folder);
	const file = resolve(root, `.${path}`);
	if (!file.startsWith(`${root}${sep}`)) return null;
	try {
		return await readFile(file);
	} catch {
		return null;
	}
}
