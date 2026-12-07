import { describe, expect, it, vi } from 'vitest';

/** Nest's constructor metadata falls back to Object when a service is missing, as a module cycle would leave it. */
vi.mock('../lock/lock.service.js', async (load) => ({ ...(await load<object>()), LockService: undefined }));
vi.mock('./projects.service.js', async (load) => ({ ...(await load<object>()), ProjectsService: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));

describe('the restart controller’s metadata without what it is given', () => {
	it('declares Object for each missing service', async () => {
		const { ServerRestartController } = await import('./server-restart.controller.js');
		expect(Reflect.getMetadata('design:paramtypes', ServerRestartController)).toEqual([Object, Object, Object]);
	}, 20_000);
});
