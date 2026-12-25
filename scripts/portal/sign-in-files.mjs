/**
 * The files of the developer portal's sign-in (the Identity Loom) and of its session, and where the portal serves
 * them. One list for both portals: the Mac's own server reads each file from its source (so a change shows at once),
 * and the composite build copies them into the site, where the server's Nginx finds them
 * (docker/developer-portal/nginx/portal.conf serves these addresses, and no others, without asking for a session).
 */
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** The script each page of the portal starts with: the idle lock (apps/developer-portal/sign-in/session.js). */
export const SESSION_SCRIPT = '/__portal/session.js';
const TAG = `<script src="${SESSION_SCRIPT}"></script>`;

/** Each address with the source file it answers with. */
export function signInFiles(root) {
	const portal = join(root, 'apps', 'developer-portal');
	const font = createRequire(join(portal, 'package.json')).resolve;
	const page = (name) => join(portal, 'sign-in', name);
	return new Map([
		['/__portal/login/index.html', page('index.html')],
		['/__portal/login/closed.html', page('closed.html')],
		['/__portal/login/identity-loom.css', page('identity-loom.css')],
		['/__portal/login/identity-loom.js', page('identity-loom.js')],
		['/__portal/login/theme.css', join(portal, 'src', 'css', 'nextgen-theme.css')],
		// The Saha Textile seal: the tab icon, the card's header and the reactor's core.
		['/__portal/login/seal.png', join(portal, 'static', 'img', 'saha-textile-seal.png')],
		['/__portal/login/inter.woff2', font('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')],
		[
			'/__portal/login/jetbrains-mono.woff2',
			font('@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'),
		],
		[SESSION_SCRIPT, page('session.js')],
	]);
}

/** A page with the session's script first in its head, before anything it shows. A page without a head stays as it is. */
export function withSession(html) {
	return html.includes(TAG) ? html : html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${TAG}`);
}

/**
 * The build's last step: the session's script in every page of the finished site, then the sign-in's own files beside
 * them. Answers how many pages carry the script and which carry none (they have no head to put it in).
 */
export async function addSignIn(site, root) {
	const names = await readdir(site, { recursive: true });
	const without = [];
	let pages = 0;
	for (const name of names.filter((file) => file.endsWith('.html'))) {
		const path = join(site, name);
		const html = await readFile(path, 'utf8');
		const changed = withSession(html);
		if (!changed.includes(TAG)) {
			without.push(name);
			continue;
		}
		pages += 1;
		await writeFile(path, changed, 'utf8');
	}
	for (const [address, source] of signInFiles(root)) {
		const target = join(site, ...address.split('/'));
		await mkdir(dirname(target), { recursive: true });
		await copyFile(source, target);
	}
	return { pages, without };
}
