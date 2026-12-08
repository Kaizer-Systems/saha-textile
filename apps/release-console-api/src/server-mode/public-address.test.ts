import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PUBLIC_URL_NAME, PublicAddress, consoleOrigin, httpsOrigin } from './public-address.js';
import { KeySourceService } from '../keys/key-source.js';

afterEach(() => {
	delete process.env['CONSOLE_KEYS_FILE'];
	vi.restoreAllMocks();
});

/** A key file of its own, holding `text`. */
function keys(text: string): KeySourceService {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-public-address-'));
	process.env['CONSOLE_KEYS_FILE'] = join(dir, 'console.env');
	writeFileSync(process.env['CONSOLE_KEYS_FILE'], text);
	return new KeySourceService();
}

describe('the console’s public address', () => {
	it('takes an https address only, as its origin', () => {
		expect(httpsOrigin('https://console.sahatextile.com/')).toBe('https://console.sahatextile.com');
		expect(httpsOrigin('http://localhost:4400')).toBeNull();
		expect(httpsOrigin('not an address')).toBeNull();
		expect(httpsOrigin('')).toBeNull();
		expect(httpsOrigin(null)).toBeNull();
		expect(consoleOrigin({})).toBe('http://localhost:4400');
		expect(consoleOrigin({ CONSOLE_ORIGIN: 'http://localhost:4487/' })).toBe('http://localhost:4487');
	});

	it('is the page address on its server, else CONSOLE_PUBLIC_URL from the settings or the key file', () => {
		const address = new PublicAddress(keys(`${PUBLIC_URL_NAME}=https://from-the-key-file.example\n`));
		expect(address.url({ CONSOLE_ORIGIN: 'https://console.sahatextile.com' })).toBe(
			'https://console.sahatextile.com',
		);
		expect(
			address.url({ CONSOLE_ORIGIN: 'http://localhost:4400', CONSOLE_PUBLIC_URL: 'https://set.example/x' }),
		).toBe('https://set.example');
		expect(address.url({ CONSOLE_ORIGIN: 'http://localhost:4400' })).toBe('https://from-the-key-file.example');
		expect(new PublicAddress(keys('')).url({})).toBeNull();
	});

	it('lets a browser use the console from its own page and from the public address', () => {
		const address = new PublicAddress(keys(`${PUBLIC_URL_NAME}=https://console.sahatextile.com\n`));
		expect(address.origins({ CONSOLE_ORIGIN: 'http://localhost:4400' })).toEqual([
			'http://localhost:4400',
			'https://console.sahatextile.com',
		]);
		// On its server the two are the same address.
		expect(address.origins({ CONSOLE_ORIGIN: 'https://console.sahatextile.com' })).toEqual([
			'https://console.sahatextile.com',
		]);
		expect(new PublicAddress(keys('')).origins({})).toEqual(['http://localhost:4400']);
		// Read from the process when nothing is handed in.
		expect(new PublicAddress(keys('')).origins()).toContain(consoleOrigin());
	});
});
