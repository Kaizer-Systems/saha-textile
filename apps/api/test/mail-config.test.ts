import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { GmailMailbox, GmailMailDrop } from '@saha-textile/adapters-mail-gmail';
import { MongoMailboxTokenStore } from '@saha-textile/adapters-db-mongo';
import { config as readSettingsFile } from 'dotenv';
import { describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import { buildMailboxPort, buildMailboxTokenStore, buildMailDrop } from '../src/infra/mail-adapters-factory';
import { UnavailableMailboxAdapter, UnavailableMailboxTokenStore } from '../src/infra/unavailable-mailbox.adapter';

const baseEnv = {
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
};

/** Generated per run; never a real client or key. */
const mailEnv = {
	GOOGLE_MAIL_CLIENT_ID: 'client.apps.googleusercontent.test',
	GOOGLE_MAIL_CLIENT_SECRET: 'not-a-real-secret',
	GOOGLE_MAIL_REDIRECT_URI: 'https://api.example.test/admin/mailboxes/oauth/callback',
	MAILBOX_TOKEN_KEY: randomBytes(32).toString('base64'),
	ADMIN_APP_URL: 'https://admin.example.test',
};

const load = (overrides: Record<string, string | undefined> = {}) =>
	loadConfig({ ...baseEnv, ...overrides } as NodeJS.ProcessEnv);

describe('Gmail mailbox configuration', () => {
	it('is off, and the API still boots, with no mail variable set', () => {
		expect(load().mail).toEqual({ domain: 'sahatextile.com' });
	});

	it('reads every value, and the shop domain can be changed', () => {
		const mail = load({ ...mailEnv, MAILBOX_DOMAIN: 'shop.test' }).mail;
		expect(mail).toMatchObject({ googleClientId: mailEnv.GOOGLE_MAIL_CLIENT_ID, domain: 'shop.test' });
		// The values the adapters are built from.
		expect(
			new GmailMailbox({
				clientId: 'c',
				clientSecret: 's',
				redirectUri: mail.redirectUri ?? '',
				domain: mail.domain,
			}).signInUrl('x'),
		).toContain('hd=shop.test');
		expect(
			() => new MongoMailboxTokenStore(new Uint8Array(Buffer.from(mail.tokenKey ?? '', 'base64'))),
		).not.toThrow();
	});

	it('builds the Gmail adapter and the encrypted token store only when configured', async () => {
		const on = load(mailEnv);
		expect(buildMailboxPort(on)).toBeInstanceOf(GmailMailbox);
		expect(buildMailboxTokenStore(on)).toBeInstanceOf(MongoMailboxTokenStore);
		// In the API app each mailbox's calls are paced by the limit every copy shares (A-07).
		const limit = { take: vi.fn(async () => ({ allowed: true, remaining: 24, retryAfterMs: 0 })) };
		const paced = buildMailboxPort(on, limit) as unknown as {
			config: { pace: (key: string, max: number, windowMs: number) => Promise<unknown> };
		};
		await paced.config.pace('gmail:care@shop.test', 25, 1_000);
		expect(limit.take).toHaveBeenCalledWith('gmail:care@shop.test', 25, 1_000);
		expect((buildMailboxPort(on) as unknown as { config: object }).config).not.toHaveProperty('pace');
		const off = load();
		expect(buildMailboxPort(off)).toBeInstanceOf(UnavailableMailboxAdapter);
		expect(buildMailboxTokenStore(off)).toBeInstanceOf(UnavailableMailboxTokenStore);
	});

	it('refuses a half-set group, naming every variable', () => {
		expect(() => load({ GOOGLE_MAIL_CLIENT_ID: 'only-this' })).toThrow(/GOOGLE_MAIL_CLIENT_SECRET.*ADMIN_APP_URL/);
	});

	it('refuses a token key that is not 32 bytes', () => {
		expect(() => load({ ...mailEnv, MAILBOX_TOKEN_KEY: randomBytes(16).toString('base64') })).toThrow(/32 bytes/);
	});
});

describe('the key that puts Contact Us messages into Gmail', () => {
	const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
	/** Google's JSON key file, as one base64 line. Made for this run alone. */
	const line = (over: object = {}) =>
		Buffer.from(
			JSON.stringify({
				type: 'service_account',
				project_id: 'p',
				client_email: 'contact@p.iam.gserviceaccount.test',
				private_key_id: 'key-1',
				private_key: pem,
				...over,
			}),
		).toString('base64');
	const keyEnv = { GOOGLE_CONTACT_MAIL_KEY: line(), CONTACT_MAIL_ADDRESS: ' WeCare@SahaTextile.com ' };

	it('reads the key and the address, and builds the way into Gmail only then', () => {
		const config = load(keyEnv);
		expect(config.mail.contactAddress).toBe('wecare@sahatextile.com');
		expect(config.mail.contactKey).toMatchObject({ email: 'contact@p.iam.gserviceaccount.test', keyId: 'key-1' });
		const drop = buildMailDrop(config);
		expect(drop).toBeInstanceOf(GmailMailDrop);
		expect(drop?.address).toBe('wecare@sahatextile.com');
		expect(buildMailDrop(load())).toBeNull();
		expect(buildMailDrop(load({ GOOGLE_CONTACT_MAIL_KEY: '', CONTACT_MAIL_ADDRESS: '' }))).toBeNull();
	});

	it('is in no test, whatever the settings file of this computer holds', () => {
		const folder = mkdtempSync(join(tmpdir(), 'saha-textile-settings-'));
		const path = join(folder, '.env');
		writeFileSync(path, `GOOGLE_CONTACT_MAIL_KEY=${line()}\nCONTACT_MAIL_ADDRESS=wecare@sahatextile.com\n`);
		readSettingsFile({ path, quiet: true });
		rmSync(folder, { recursive: true });
		expect(process.env.GOOGLE_CONTACT_MAIL_KEY).toBe('');
		expect(buildMailDrop(loadConfig({ ...process.env, ...baseEnv }))).toBeNull();
	});

	it('shows no key when the settings are printed', () => {
		const config = load(keyEnv);
		const printed = inspect(config, { depth: 10 }) + JSON.stringify(config);
		for (const part of pem.split('\n').slice(1, 4)) expect(printed).not.toContain(part);
		expect(printed).not.toContain(keyEnv.GOOGLE_CONTACT_MAIL_KEY.slice(0, 40));
	});

	it('refuses one without the other, and an address outside the shop domain', () => {
		expect(() => load({ GOOGLE_CONTACT_MAIL_KEY: line() })).toThrow(/CONTACT_MAIL_ADDRESS together, or neither/);
		expect(() => load({ CONTACT_MAIL_ADDRESS: 'wecare@sahatextile.com' })).toThrow(/together, or neither/);
		expect(() => load({ ...keyEnv, CONTACT_MAIL_ADDRESS: 'shop@gmail.com' })).toThrow(
			/a mailbox on MAILBOX_DOMAIN/,
		);
		expect(() => load({ ...keyEnv, CONTACT_MAIL_ADDRESS: 'wecare' })).toThrow(/must be an email address/);
	});

	it('refuses a key it cannot read, without a word of what it read', () => {
		for (const bad of [
			'not base64 at all',
			Buffer.from('{"private_key":"SECRET-PART"').toString('base64'),
			line({ private_key: 'SECRET-PART' }),
			line({ private_key_id: undefined }),
		]) {
			let said = '';
			try {
				load({ ...keyEnv, GOOGLE_CONTACT_MAIL_KEY: bad });
			} catch (error) {
				said = inspect(error, { depth: 10 });
			}
			expect(said).toContain('must be the whole JSON key file Google gave, as one base64 line');
			expect(said).not.toContain('SECRET-PART');
			expect(said).not.toContain(bad);
			expect(said).not.toContain(pem.split('\n')[1]);
		}
	});
});
