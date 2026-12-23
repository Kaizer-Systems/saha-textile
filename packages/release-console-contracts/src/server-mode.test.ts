import { describe, expect, it } from 'vitest';

import { consoleModeNameSchema, consoleModeSchema } from './index.js';

describe('the console’s mode', () => {
	it('is the Mac or a server, and nothing else', () => {
		expect(consoleModeNameSchema.parse('mac')).toBe('mac');
		expect(consoleModeNameSchema.parse('server')).toBe('server');
		expect(consoleModeNameSchema.safeParse('cloud').success).toBe(false);
	});

	it('says which server-only parts are on with yes or no only', () => {
		const mode = { mode: 'server', helper: false, infisical: true, access: true, fleetFromServer: false };
		// An older console API says nothing of the identity's /servers writes: off (Infisical Free, 7 Dec 2026).
		expect(consoleModeSchema.parse(mode)).toEqual({ ...mode, infisicalWrites: false });
		expect(consoleModeSchema.parse({ ...mode, infisicalWrites: true }).infisicalWrites).toBe(true);
		expect(consoleModeSchema.safeParse({ ...mode, access: 'yes' }).success).toBe(false);
	});
});
