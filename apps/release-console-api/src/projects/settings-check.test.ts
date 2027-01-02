import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BadRequestException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectsController } from './projects.controller.js';
import { SAHA_TEXTILE } from './saha-textile.fixture.js';
import { LockService } from '../lock/lock.service.js';
import { readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AttentionService } from './attention.service.js';
import type { ProjectsService } from './projects.service.js';
import type { VendorReadsService } from './vendor-reads.service.js';

/**
 * Owner msg 66 ("Then yes, require it."): on the console's server, a project setting (key links, vendor slots,
 * repositories with their environments and domains, a project itself) takes the device check and is audited, since
 * it decides where a later confirmed change lands. On the Mac nothing changes.
 */

const PIN = '482913';
const repo = { ...(SAHA_TEXTILE.repositories[0] as object), id: 'shop', name: 'Shop' };

let store: ConsoleStore;
beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-settings-'));
	store = new ConsoleStore();
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
});

function routes(mode: 'server' | 'mac') {
	const lock = new LockService(store);
	const session = lock.setup(PIN);
	const projects = {
		add: vi.fn(() => ({ id: 'acme' })),
		remove: vi.fn(),
		linkKey: vi.fn(async (_project: string, _key: unknown, also: () => void) => {
			also();
			return { id: 'do' };
		}),
		removeKey: vi.fn(),
		setSlotKeys: vi.fn(() => ({ id: 'acme' })),
		addRepository: vi.fn(() => ({ id: 'acme' })),
		updateRepository: vi.fn(() => ({ id: 'acme' })),
		removeRepository: vi.fn(() => ({ id: 'acme' })),
	};
	const c = new ProjectsController(
		projects as unknown as ProjectsService,
		{} as VendorReadsService,
		{ forget: vi.fn() } as unknown as AttentionService,
		store,
		{} as never,
		lock,
		readServerEnv({ CONSOLE_MODE: mode }),
	);
	const req = { headers: { 'x-console-session': session } };
	return { c, projects, lock, session, req };
}

const project = { ...SAHA_TEXTILE, name: 'Acme' };
const key = { id: 'do', kind: 'do-read', label: 'DigitalOcean read' };
const slot = { repositoryId: 'shop', slot: 'cloud', keyIds: ['do'] };

/** Every project setting route, with its request body (pin added when given). */
type Req = { headers: Record<string, string> };
const calls = (c: ProjectsController, req: Req, pin?: string): (() => unknown)[] => {
	const at = (body: object) => (pin ? { ...body, pin } : body);
	const empty = pin ? { pin } : undefined;
	return [
		() => c.add(req, at(project)),
		() => c.remove(req, 'acme', empty),
		() => c.storeKey(req, 'acme', at(key)),
		() => c.removeKey(req, 'acme', 'do', empty),
		() => c.slots(req, 'acme', at(slot)),
		() => c.addRepository(req, 'acme', at(repo)),
		() => c.updateRepository(req, 'acme', 'shop', at({ ...repo, was: repo })),
		() => c.removeRepository(req, 'acme', 'shop', empty),
	];
};

/** A route's answer as a promise, its refusal a rejection (some routes answer at once, some later). */
const run = async (call: () => unknown): Promise<unknown> => call();

describe('project settings on the console’s server', () => {
	it('are refused without the device check, and with a wrong one, before anything changes', async () => {
		const { c, projects, req } = routes('server');
		for (const call of calls(c, req)) await expect(run(call)).rejects.toMatchObject({ status: 400 });
		for (const call of calls(c, req, '000000').slice(0, 3))
			await expect(run(call)).rejects.toMatchObject({ status: 403 });
		for (const fn of Object.values(projects)) expect(fn).not.toHaveBeenCalled();
		expect(store.auditEntries(null, 1)[0]?.action).toBe('confirm-failed');
	});

	it('go through with the device check, each audited with what it changed', async () => {
		const { c, projects, req } = routes('server');
		for (const call of calls(c, req, PIN)) await call();
		for (const fn of Object.values(projects)) expect(fn).toHaveBeenCalledTimes(1);
		expect(projects.linkKey).toHaveBeenCalledWith(
			'acme',
			expect.not.objectContaining({ pin: PIN }),
			expect.any(Function),
		);
		expect(
			store
				.auditEntries('acme', 20)
				.filter((e) => e.action === 'setting-changed')
				.map((e) => e.detail)
				.reverse(),
		).toEqual([
			'add the project Acme · on the console’s server',
			'remove the project acme · on the console’s server',
			'link the key DigitalOcean read (do) · on the console’s server',
			'unlink the key do · on the console’s server',
			'give shop’s cloud do · on the console’s server',
			'add the repository Shop · on the console’s server',
			'change the repository shop (its keys, environments and domains) · on the console’s server',
			'remove the repository shop · on the console’s server',
		]);
		// A key leaves a slot by being unlinked: a slot given no key is no request.
		expect(() => c.slots(req, 'acme', { ...slot, keyIds: [], pin: PIN })).toThrow(BadRequestException);
	});

	it('take one passkey check for one save of several requests, within its two minutes', async () => {
		const { c, lock, session, req } = routes('server');
		const told = vi.fn();
		lock.onConfirmed(told);
		const code = lock.grantCheck(session);
		await c.storeKey(req, 'acme', { ...key, pin: code });
		await c.slots(req, 'acme', { ...slot, pin: code });
		await c.slots(req, 'acme', { ...slot, pin: code });
		// Each request of the save is still a confirmed change, told as one.
		expect(told).toHaveBeenCalledTimes(3);
		expect(told).toHaveBeenLastCalledWith(null, 'give shop’s cloud do');
		// Another session cannot use it; once its time is over, it is a wrong try.
		const other = { headers: { 'x-console-session': lock.unlock(PIN) } };
		await expect(run(() => c.slots(other, 'acme', { ...slot, pin: code }))).rejects.toMatchObject({ status: 403 });
		expect(() => lock.confirmSetting(undefined, code, 'x')).toThrow(/Unlock first/);
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000);
		await expect(run(() => c.slots(req, 'acme', { ...slot, pin: code }))).rejects.toMatchObject({
			status: 403,
		});
	});
});

describe('project settings on the Mac', () => {
	it('stay as they are: no device check, no audit line', async () => {
		const { c, projects, req } = routes('mac');
		for (const call of calls(c, req)) await call();
		for (const fn of Object.values(projects)) expect(fn).toHaveBeenCalledTimes(1);
		expect(store.auditEntries('acme', 5).filter((e) => e.action === 'setting-changed')).toEqual([]);
	});
});
