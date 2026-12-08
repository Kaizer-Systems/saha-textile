import { Injectable } from '@nestjs/common';

import { KeySourceService } from '../keys/key-source.js';

/**
 * The console's public address (console.sahatextile.com): where the agents send, and where the owner opens the
 * console from anywhere. Not a secret. On its server it is the console's own page address (`CONSOLE_ORIGIN`, https);
 * on the Mac it is `CONSOLE_PUBLIC_URL`, which `pnpm console:env` writes into the key file from Infisical /tools
 * (`CONSOLE_ORIGIN`, the same value the tools deploy and the tunnel use) and `pnpm console:tunnel start` puts in
 * the console's environment. Unknown only when neither is set.
 */
export const PUBLIC_URL_NAME = 'CONSOLE_PUBLIC_URL';

/** An address's origin when it is https (the only kind a public address can be), else null. */
export function httpsOrigin(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' ? url.origin : null;
	} catch {
		return null;
	}
}

/** The page address of this console itself: `CONSOLE_ORIGIN`, http://localhost:4400 on a Mac by default. */
export const consoleOrigin = (env: Readonly<Record<string, string | undefined>> = process.env): string =>
	new URL(env['CONSOLE_ORIGIN'] || 'http://localhost:4400').origin;

@Injectable()
export class PublicAddress {
	constructor(private readonly keys: KeySourceService) {}

	/** The public address's origin (`https://console.sahatextile.com`), read each time (the key file may change). */
	url(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
		return (
			httpsOrigin(env['CONSOLE_ORIGIN']) ??
			httpsOrigin(env[PUBLIC_URL_NAME]) ??
			httpsOrigin(this.keys.get(PUBLIC_URL_NAME))
		);
	}

	/** The page addresses a browser may use this console from: its own, and the public address when it differs. */
	origins(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
		const own = consoleOrigin(env);
		const pub = this.url(env);
		return pub && pub !== own ? [own, pub] : [own];
	}
}
