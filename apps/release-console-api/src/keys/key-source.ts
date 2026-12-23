import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CONSOLE_KEYS_FOLDER, type KeySource } from '@saha-textile/release-console-contracts';

import { CONSOLE_KEY_NAMES, EITHER_ONE, OPTIONAL_KEY_NAMES } from './console-key-names.js';
import { InfisicalIdentity } from '../server-mode/infisical-identity.js';

/**
 * The console's key file: `CONSOLE_KEYS_FILE`, or `docker/release-console/env/console.env` beside the
 * repository when the console runs on the Mac outside Docker. Inside Docker it is mounted read-only
 * at `/run/secrets/console.env`.
 */
export function keysFile(): string {
	return process.env['CONSOLE_KEYS_FILE'] ?? resolve(process.cwd(), '../../docker/release-console/env/console.env');
}

const withValue = (entries: [string, string | undefined][]): Map<string, string> =>
	new Map(entries.filter(([, v]) => typeof v === 'string' && v.length > 0) as [string, string][]);

const readValues = (file: string): Map<string, string> =>
	withValue(Object.entries(parseEnv(readFileSync(file, 'utf8'))));

/** The key file's filled values, read once (the start's settings use it), or null when there is no file. */
export function keyFileValues(file = keysFile()): Map<string, string> | null {
	return existsSync(file) ? readValues(file) : null;
}

/** Key values and when they were read. */
interface ReadKeys {
	values: Map<string, string>;
	readAt: string;
}

/**
 * Reads key values from the key file that `pnpm console:env` writes from Infisical with the owner's
 * login. The file is read again whenever it changes, so a refresh needs no restart. Values stay in
 * this process; only names ever leave it.
 *
 * On its server the same file is written by Deploy tools from Infisical (saha-textile-tools · /release-console), as
 * Infisical's Free plan allows the console no identity of its own (owner, 7 Dec 2026). Should it ever have one
 * (`CONSOLE_INFISICAL_*`), the keys are read from Infisical once at start instead, and the key file is not used.
 */
@Injectable()
export class KeySourceService implements OnModuleInit {
	private cache: (ReadKeys & { mtimeMs: number }) | null = null;
	/** The keys read with the machine identity at start, and where from; null when the key file is used. */
	private fromIdentity: (ReadKeys & { place: string }) | null = null;

	constructor(private readonly identity?: InfisicalIdentity) {}

	/** With a machine identity, the keys come from Infisical before the console answers anything. */
	async onModuleInit(): Promise<void> {
		if (!this.identity?.available()) return;
		const values = withValue(Object.entries(await this.identity.readKeys()));
		this.fromIdentity = { values, readAt: new Date().toISOString(), place: this.identity.where() };
	}

	private load(): ReadKeys | null {
		if (this.fromIdentity) return this.fromIdentity;
		const file = keysFile();
		if (!existsSync(file)) {
			this.cache = null;
			return null;
		}
		const mtimeMs = statSync(file).mtimeMs;
		if (this.cache?.mtimeMs !== mtimeMs) {
			const values = readValues(file);
			this.cache = { mtimeMs, values, readAt: new Date(mtimeMs).toISOString() };
		}
		return this.cache;
	}

	/** One name's value, or `null` when the file lacks it or holds it blank. */
	get(name: string): string | null {
		return this.load()?.values.get(name) ?? null;
	}

	/** The names with a value, the file's place and when it was written. Never a value. */
	describe(): KeySource {
		const read = this.load();
		const names = read ? [...read.values.keys()].sort() : [];
		const absent = CONSOLE_KEY_NAMES.filter((n) => !names.includes(n));
		const covered = (n: string) =>
			EITHER_ONE.some((pair) => pair.includes(n) && pair.some((m) => names.includes(m)));
		return {
			file: this.fromIdentity?.place ?? keysFile(),
			present: read !== null,
			readAt: read?.readAt ?? null,
			names,
			missing: absent.filter((n) => !OPTIONAL_KEY_NAMES.includes(n) && !covered(n)),
			optionalBlank: absent.filter((n) => OPTIONAL_KEY_NAMES.includes(n) || covered(n)),
			folder: this.fromIdentity?.place ?? CONSOLE_KEYS_FOLDER,
		};
	}
}
