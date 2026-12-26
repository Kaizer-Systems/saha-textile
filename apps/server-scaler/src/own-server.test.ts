import { describe, expect, it } from 'vitest';

import type { Io } from './io.js';
import { opsHeaders, ownServer } from './own-server.js';

const holding = (text: string | null) => ({ read: async () => text }) as unknown as Io;
const self = { server: 'web-1', privateAddress: '10.10.0.1', publicAddress: null, parts: ['api'] };

describe('this server’s name', () => {
	it('is read from self.json, and is none on a layout of one server or while the file can’t be read', async () => {
		expect(await ownServer(holding(JSON.stringify(self)), '/h/self.json')).toEqual(self);
		for (const text of [JSON.stringify({ ...self, server: null }), 'not json', null])
			expect(await ownServer(holding(text), '/h/self.json')).toBeNull();
	});

	it('goes with the ops key on every call, and is left out when there is none', async () => {
		expect(await opsHeaders('key', async () => 'web-1')).toEqual({
			authorization: 'Bearer key',
			'x-ops-server': 'web-1',
		});
		expect(await opsHeaders('key', async () => null)).toEqual({ authorization: 'Bearer key' });
	});
});
