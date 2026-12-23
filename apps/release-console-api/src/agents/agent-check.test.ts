import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRegistry } from './agent-registry.js';
import { AgentsController } from './agents.controller.js';
import { LockService } from '../lock/lock.service.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * Owner msg 66: enrolling a server's agent (its key shown once included) and revoking it take the device check and
 * are audited. They did already, on the Mac and on the console's server alike, so nothing changes on the Mac.
 */

const PIN = '482913';
let store: ConsoleStore;
beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-agent-check-'));
	store = new ConsoleStore();
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
});

function make() {
	const lock = new LockService(store);
	const session = lock.setup(PIN);
	const agents = new AgentRegistry(store);
	const c = new AgentsController(
		agents,
		lock,
		store,
		{} as never,
		{ repository: vi.fn() } as never,
		{ enabled: () => false } as never,
	);
	return { c, agents, req: { headers: { 'x-console-session': session } } };
}

const body = { environment: 'staging', server: 'app-1', keyTo: 'show' as const };

describe('an agent’s enrol and revoke', () => {
	it('are refused without the device check or with a wrong one, before any key changes', async () => {
		const { c, agents, req } = make();
		await expect(c.enrol(req, body)).rejects.toMatchObject({ status: 400 });
		await expect(c.enrol(req, { ...body, pin: '000000' })).rejects.toMatchObject({ status: 403 });
		expect(agents.enrolled('staging', 'app-1')).toBeNull();
		await c.enrol(req, { ...body, pin: PIN });
		expect(() => c.revoke(req, { ...body, pin: '000000' })).toThrow(expect.objectContaining({ status: 403 }));
		expect(agents.enrolled('staging', 'app-1')).not.toBeNull();
	});

	it('go through with it, each audited', async () => {
		const { c, agents, req } = make();
		expect((await c.enrol(req, { ...body, pin: PIN })).privateKey).toEqual(expect.any(String));
		expect(c.revoke(req, { ...body, pin: PIN })).toEqual({ revoked: true });
		expect(agents.enrolled('staging', 'app-1')).toBeNull();
		expect(
			store
				.auditEntries(null, 5)
				.map((e) => e.action)
				.filter((a) => a.startsWith('agent-')),
		).toEqual(['agent-revoked', 'agent-enrolled']);
	});
});
