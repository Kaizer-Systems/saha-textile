import { ForbiddenException } from '@nestjs/common';
import { repositorySchema } from '@saha-textile/release-console-contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerRestartController } from './server-restart.controller.js';
import * as deploys from '../vendors/github-deploys.js';
import * as restarts from '../vendors/github-restarts.js';
import { VendorError } from '../vendors/http.js';

vi.mock('../vendors/github-deploys.js', () => ({ reviewServerDeploy: vi.fn(async () => undefined) }));
vi.mock('../vendors/github-restarts.js', () => ({
	startServerRestart: vi.fn(async () => undefined),
	serverRestartRun: vi.fn(async () => null),
	restartWaitingOn: vi.fn(async () => [41]),
}));

const req = { headers: { 'x-console-session': 's1' } } as never;
const REQUEST = '0123456789ab';
const repo = repositorySchema.parse({
	id: 'saha-textile',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile', keyId: 'gh' },
	environments: [
		{ name: 'local', label: 'Local' },
		{ name: 'staging', label: 'Staging', cloudId: 'digitalocean' },
		{ name: 'production', label: 'Production', cloudId: 'digitalocean' },
		{ name: 'dev-server', label: 'Dev server', cloudId: 'digitalocean', branch: 'feat/x' },
	],
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean' }],
});

function controller(pinOk = true) {
	const projects = {
		repository: vi.fn(() => ({ project: { id: 'saha-textile', keys: [{ id: 'gh' }] }, repo })),
		valueOf: vi.fn(async () => 'github-key-not-real'),
	};
	const lock = {
		confirm: vi.fn(() => {
			if (!pinOk) throw new ForbiddenException('Wrong PIN or password.');
		}),
	};
	const store = { audit: vi.fn() };
	return { c: new ServerRestartController(projects as never, lock as never, store as never), lock, store };
}

describe('restarting a container on a server from the console', () => {
	beforeEach(() => vi.clearAllMocks());

	it('starts the restart after the device check, on the environment’s branch, and records it', async () => {
		const { c, lock, store } = controller();
		const body = { pin: '482913', server: 'app-1', part: 'worker-1' };
		const answer = await c.start(req, 'saha-textile', 'saha-textile', 'production', body);
		// R1 #2: each restart has its own request id, which finds its run.
		expect(answer.request).toMatch(/^[0-9a-f]{12}$/);
		expect((await c.start(req, 'saha-textile', 'saha-textile', 'production', body)).request).not.toBe(
			answer.request,
		);
		expect(lock.confirm).toHaveBeenCalledWith('s1', '482913', 'restart worker-1 on app-1 in production');
		expect(restarts.startServerRestart).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			'production',
			'github-key-not-real',
			'main',
			'app-1',
			'worker-1',
			answer.request,
		);
		expect(store.audit).toHaveBeenCalledWith(
			'saha-textile',
			'server-restart-started',
			`saha-textile · Production → GitHub environment production · restart worker-1 on app-1 · ${answer.request}`,
		);
		// A development server restarts from its own branch.
		await c.start(req, 'saha-textile', 'saha-textile', 'dev-server', body);
		expect(vi.mocked(restarts.startServerRestart).mock.calls.at(-1)?.[3]).toBe('feat/x');
	});

	it('starts nothing on a wrong device check, a bad name, or an environment on this computer', async () => {
		const wrong = controller(false);
		const body = { pin: '135790', server: 'app-1', part: 'worker-1' };
		await expect(wrong.c.start(req, 'saha-textile', 'saha-textile', 'staging', body)).rejects.toThrow(/Wrong PIN/);
		const { c } = controller();
		await expect(
			c.start(req, 'saha-textile', 'saha-textile', 'staging', { ...body, part: 'x;id' }),
		).rejects.toThrow();
		await expect(c.start(req, 'saha-textile', 'saha-textile', 'local', body)).rejects.toThrow(
			/runs on this computer/,
		);
		expect(restarts.startServerRestart).not.toHaveBeenCalled();
		vi.mocked(restarts.startServerRestart).mockRejectedValueOnce(new VendorError('GitHub answered 500.', 500));
		await expect(c.start(req, 'saha-textile', 'saha-textile', 'staging', body)).rejects.toMatchObject({
			status: 500,
		});
		vi.mocked(restarts.startServerRestart).mockRejectedValueOnce(new VendorError('Odd answer.', 302));
		await expect(c.start(req, 'saha-textile', 'saha-textile', 'staging', body)).rejects.toMatchObject({
			status: 502,
		});
		vi.mocked(restarts.startServerRestart).mockRejectedValueOnce(new Error('boom'));
		await expect(c.start(req, 'saha-textile', 'saha-textile', 'staging', body)).rejects.toThrow('boom');
	});

	it('follows the restart it started', async () => {
		const { c } = controller();
		vi.mocked(restarts.serverRestartRun).mockResolvedValueOnce({ id: 7 } as never);
		const q = { server: 'app-1', part: 'worker-1', request: REQUEST };
		expect(await c.view('saha-textile', 'saha-textile', 'staging', q)).toEqual({ run: { id: 7 } });
		expect(restarts.serverRestartRun).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			'staging',
			'github-key-not-real',
			q,
		);
		await expect(c.view('saha-textile', 'saha-textile', 'staging', { ...q, request: 'x' })).rejects.toThrow();
		await expect(c.view('saha-textile', 'saha-textile', 'nowhere', q)).rejects.toThrow(
			/has no environment nowhere/,
		);
		// A project or repository the console does not know is the projects service's own refusal.
		const gone = controller();
		const projects = (gone.c as unknown as { projects: { repository: ReturnType<typeof vi.fn> } }).projects;
		projects.repository.mockImplementationOnce(() => {
			throw new Error('No such project.');
		});
		await expect(gone.c.view('nope', 'saha-textile', 'staging', q)).rejects.toThrow('No such project.');
	});

	it('R1 #9: approves or rejects the restart the check named, after the device check, and records it', async () => {
		const { c, lock, store } = controller();
		const named = { pin: '482913', runId: 7, server: 'app-1', part: 'worker-1', request: REQUEST };
		await c.review(req, 'saha-textile', 'saha-textile', 'production', { ...named, approve: true });
		expect(lock.confirm).toHaveBeenCalledWith(
			's1',
			'482913',
			'approve the restart of worker-1 on app-1 in production',
		);
		expect(restarts.restartWaitingOn).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			'production',
			'github-key-not-real',
			7,
			{ server: 'app-1', part: 'worker-1', request: REQUEST },
		);
		expect(deploys.reviewServerDeploy).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			7,
			[41],
			true,
			'github-key-not-real',
		);
		expect(store.audit).toHaveBeenCalledWith(
			'saha-textile',
			'server-restart-approved',
			`saha-textile · Production · worker-1 on app-1 · run 7 · ${REQUEST}`,
		);
		await c.review(req, 'saha-textile', 'saha-textile', 'production', { ...named, approve: false });
		expect(lock.confirm).toHaveBeenLastCalledWith(
			's1',
			'482913',
			'reject the restart of worker-1 on app-1 in production',
		);
		expect(store.audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'server-restart-rejected',
			`saha-textile · Production · worker-1 on app-1 · run 7 · ${REQUEST}`,
		);
		vi.mocked(restarts.restartWaitingOn).mockRejectedValueOnce(new VendorError('Not waiting.', 409));
		await expect(
			c.review(req, 'saha-textile', 'saha-textile', 'production', { ...named, approve: true }),
		).rejects.toMatchObject({ status: 409 });
		// An approval that does not name the restart is refused before anything is asked.
		await expect(
			c.review(req, 'saha-textile', 'saha-textile', 'production', { pin: '482913', runId: 7, approve: true }),
		).rejects.toThrow();
	});
});
