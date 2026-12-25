import { describe, expect, it } from 'vitest';

import { LOGINS } from '../test/kit.js';
import { packLogins } from './logins.js';
import { SettingsError, messageOf, readSettings } from './settings.js';

const BASE = { PORTAL_ANSWERS_DATA_DIR: '/data', PORTAL_ANSWERS_QUESTIONS: '/data/questions.json' };
const ACCESS = { PORTAL_ACCESS_TEAM: 'saha-textile', PORTAL_ACCESS_AUD: 'aud-tag' };

/** The message a setting stops the program with. */
function refusal(env: Record<string, string | undefined>): string {
	try {
		readSettings(env);
	} catch (error) {
		expect(error).toBeInstanceOf(SettingsError);
		return messageOf(error);
	}
	throw new Error('readSettings took it');
}

describe('settings', () => {
	it('reads the defaults on the Mac: this computer, 127.0.0.1:8090, no Access, the logins of its own file', () => {
		const settings = readSettings({
			...BASE,
			PORTAL_ANSWERS_ALLOW_LOCAL: '1',
			PORTAL_ANSWERS_HOST: '',
			PORTAL_ANSWERS_PORT: '',
		});
		expect(settings).toEqual({
			dataDir: '/data',
			questionsFile: '/data/questions.json',
			host: '127.0.0.1',
			port: 8090,
			access: null,
			logins: null,
			linkCheck: null,
			allowLocal: true,
			devOrigin: null,
		});
	});

	it('reads Access, the logins, the release check’s token and a dev origin', () => {
		const settings = readSettings({
			...BASE,
			...ACCESS,
			PORTAL_LOGINS: packLogins(LOGINS),
			PORTAL_LINK_CHECK_CLIENT_ID: 'check.access',
			PORTAL_ANSWERS_ALLOW_LOCAL: '1',
			PORTAL_ANSWERS_DEV_ORIGIN: 'http://localhost:3215',
			PORTAL_ANSWERS_HOST: '0.0.0.0',
			PORTAL_ANSWERS_PORT: '9000',
		});
		expect(settings.access).toEqual({ team: 'saha-textile', aud: 'aud-tag' });
		expect(settings.logins).toEqual(LOGINS);
		expect(settings.linkCheck).toBe('check.access');
		expect(settings).toMatchObject({
			allowLocal: true,
			devOrigin: 'http://localhost:3215',
			host: '0.0.0.0',
			port: 9000,
		});
		expect(readSettings({ ...BASE, ...ACCESS }).allowLocal).toBe(false);
	});

	it('stops on a setting it cannot use, naming the setting and never an email', () => {
		expect(refusal({})).toMatch(/PORTAL_ANSWERS_DATA_DIR/);
		expect(refusal({ ...BASE, PORTAL_ANSWERS_ALLOW_LOCAL: '1', PORTAL_ANSWERS_PORT: '70000' })).toMatch(
			/PORTAL_ANSWERS_PORT/,
		);
		expect(refusal({ ...BASE, PORTAL_ANSWERS_ALLOW_LOCAL: 'yes' })).toMatch(/PORTAL_ANSWERS_ALLOW_LOCAL/);
		expect(refusal({ ...BASE, PORTAL_ACCESS_TEAM: 'x' })).toMatch(/set both or neither/);
		expect(refusal({ ...BASE, PORTAL_ACCESS_AUD: 'x', PORTAL_ANSWERS_ALLOW_LOCAL: '1' })).toMatch(
			/set both or neither/,
		);
		expect(refusal({ ...BASE, PORTAL_ACCESS_TEAM: 'Not A Team', PORTAL_ACCESS_AUD: 'x' })).toMatch(
			/team name alone/,
		);
		expect(refusal({ ...BASE, ...ACCESS, PORTAL_LOGINS: 'secret words' })).toMatch(/PORTAL_LOGINS/);
		const nobodyInCharge = Buffer.from(JSON.stringify(LOGINS.slice(1))).toString('base64url');
		const bad = refusal({ ...BASE, ...ACCESS, PORTAL_LOGINS: nobodyInCharge });
		expect(bad).toMatch(/one login at least is a developer/);
		expect(bad).not.toMatch(/example\.test/);
		expect(
			refusal({
				...BASE,
				PORTAL_ANSWERS_DEV_ORIGIN: 'http://localhost:3215',
				...ACCESS,
			}),
		).toMatch(/only with PORTAL_ANSWERS_ALLOW_LOCAL=1/);
		expect(
			refusal({
				...BASE,
				PORTAL_ANSWERS_ALLOW_LOCAL: '1',
				PORTAL_ANSWERS_DEV_ORIGIN: 'http://localhost:3215/page',
			}),
		).toMatch(/one exact origin/);
		expect(
			refusal({ ...BASE, PORTAL_ANSWERS_ALLOW_LOCAL: '1', PORTAL_ANSWERS_DEV_ORIGIN: 'not an origin' }),
		).toMatch(/one exact origin/);
		expect(refusal({ ...BASE })).toMatch(/nobody could sign in/);
		expect(refusal({ ...BASE, PORTAL_ANSWERS_ALLOW_LOCAL: '0' })).toMatch(/nobody could sign in/);
	});

	it('words any error', () => {
		expect(messageOf(new Error('boom'))).toBe('boom');
		expect(messageOf('plain')).toBe('plain');
	});
});
