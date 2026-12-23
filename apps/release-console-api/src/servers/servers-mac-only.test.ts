import { serverDraftOf } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DropletJobs } from './droplet-jobs.js';
import { ServersController } from './servers.controller.js';
import { RunnerClient } from '../runner/runner-client.js';

import type { LockService } from '../lock/lock.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { ConsoleStore } from '../store/console-store.js';

/**
 * Review R5 F1: on the console's server, Create droplet, Finish setup and Renew token are On the Mac only. They were
 * refused only when the job first called the Mac helper, after their DigitalOcean and Cloudflare writes; now they are
 * refused before the PIN and before any write.
 */
afterEach(() => vi.unstubAllEnvs());

function controller(mode: 'mac' | 'server') {
	vi.stubEnv('CONSOLE_MODE', mode);
	const jobs = new DropletJobs({} as ProjectsService, {} as ConsoleStore, new RunnerClient());
	const startCreate = vi.spyOn(jobs, 'startCreate').mockResolvedValue({ id: 'job' } as never);
	const startFix = vi.spyOn(jobs, 'startFix').mockResolvedValue({ id: 'job' } as never);
	const lock = { confirm: vi.fn() };
	return { c: new ServersController(jobs, lock as unknown as LockService), startCreate, startFix, lock };
}
const req = { headers: {} } as never;
const draft = { ...serverDraftOf('saha-textile', 'staging'), sshKeyIds: [7] };

describe('the Mac-only server jobs on the console’s server', () => {
	it('refuses Create, Finish setup and Renew token before the PIN and before any write', async () => {
		const { c, startCreate, startFix, lock } = controller('server');
		const create = c.create(
			'p',
			'r',
			'do1',
			{ pin: '135790', confirm: 'x', draft, adminPassword: 'example words', sshEmails: ['owner@example.test'] },
			req,
		);
		await expect(create).rejects.toMatchObject({
			status: 409,
			message:
				'On the Mac only. Create fills in the droplet’s first-boot file on the Mac, with the Mac’s own Infisical sign-in. Open the console on the Mac to create it.',
		});
		for (const kind of ['finish', 'renew'] as const)
			await expect(
				c.fix('p', 'r', 'do1', { pin: '135790', environment: 'staging', kind }, req),
			).rejects.toMatchObject({
				status: 409,
				message:
					'On the Mac only. Finish setup and Renew token save the server’s deploy token in GitHub through the Mac helper. Open the console on the Mac to run them.',
			});
		expect(lock.confirm).not.toHaveBeenCalled();
		expect(startCreate).not.toHaveBeenCalled();
		expect(startFix).not.toHaveBeenCalled();
	});

	it('runs them on the Mac, after the PIN', async () => {
		const { c, startFix, lock } = controller('mac');
		await c.fix('p', 'r', 'do1', { pin: '135790', environment: 'staging', kind: 'renew' }, req);
		expect(lock.confirm).toHaveBeenCalled();
		expect(startFix).toHaveBeenCalled();
	});
});
