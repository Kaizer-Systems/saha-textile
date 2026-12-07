import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONSOLE_CSP, appBuild, appFile } from './app-files.js';
import { AppFilesController } from './app-files.controller.js';

describe('console app files', () => {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-app-'));
	mkdirSync(join(dir, 'assets'));
	writeFileSync(join(dir, 'index.html'), '<rc-root></rc-root>');
	writeFileSync(join(dir, 'assets', 'main-ABCD1234.js'), 'x');

	it('serves built files with long caching and the page without', () => {
		expect(appFile(dir, '/assets/main-ABCD1234.js')).toMatchObject({
			type: 'text/javascript; charset=utf-8',
			cache: 'public, max-age=31536000, immutable',
		});
		expect(appFile(dir, '/')).toMatchObject({ type: 'text/html; charset=utf-8', cache: 'no-store' });
	});

	it('answers any app route with the page so the app’s router takes it', () => {
		expect(appFile(dir, '/p/saha-textile/r/saha-textile/pipeline?tab=list')?.body.toString()).toContain('rc-root');
	});

	it('never leaves the app folder and never answers API paths', () => {
		expect(appFile(dir, '/../../etc/passwd')?.body.toString()).toContain('rc-root');
		expect(appFile(dir, '/%2e%2e/%2e%2e/etc/passwd')?.body.toString()).toContain('rc-root');
		expect(appFile(dir, '/api/projects')).toBeNull();
		expect(appFile(undefined, '/')).toBeNull();
	});

	it('fingerprints the app by its page, and has none without an app', () => {
		const before = appBuild(dir);
		expect(before).toMatch(/^[0-9a-f]{12}$/);
		writeFileSync(join(dir, 'index.html'), '<rc-root></rc-root><script src="/assets/main-EFGH5678.js"></script>');
		expect(appBuild(dir)).not.toBe(before);
		expect(appBuild(undefined)).toBeNull();
		expect(appBuild(join(dir, 'assets'))).toBeNull();
	});

	it('sends the page with its Content Security Policy: its own address, Iconify’s icons and GitHub’s pictures only', () => {
		const headers = new Map<string, string>();
		const reply = {
			header: (name: string, value: string) => (headers.set(name, value), reply),
			send: () => undefined,
		};
		process.env['CONSOLE_APP_DIR'] = dir;
		try {
			new AppFilesController().file({ url: '/' }, reply);
		} finally {
			delete process.env['CONSOLE_APP_DIR'];
		}
		expect(headers.get('content-security-policy')).toBe(CONSOLE_CSP);
		const policy = Object.fromEntries(
			CONSOLE_CSP.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]),
		);
		// Scripts only from the console: no inline script, no eval, no other host.
		expect(policy['script-src']).toBe("'self'");
		// Outside hosts: Iconify's icons (images, and the icons' warm-up fetch), and the pictures GitHub draws into its
		// rendered Markdown, as pictures only (before 7 Dec's fix a pull request's screenshots showed as broken images).
		expect(policy['img-src']).toBe(
			"'self' data: blob: https://api.iconify.design https://github.com https://camo.githubusercontent.com https://raw.githubusercontent.com https://user-images.githubusercontent.com https://private-user-images.githubusercontent.com https://github.githubassets.com",
		);
		expect(policy['connect-src']).toBe("'self' https://api.iconify.design");
		for (const [directive, sources] of Object.entries(policy))
			if (directive !== 'img-src' && directive !== 'connect-src') expect(sources).not.toContain('https:');
		// The service worker, the live streams and the manifest are the console's own.
		expect(policy['worker-src']).toBe("'self'");
		expect(policy['connect-src']).toContain("'self'");
		expect(policy['frame-ancestors']).toBe("'none'");
	});
});
