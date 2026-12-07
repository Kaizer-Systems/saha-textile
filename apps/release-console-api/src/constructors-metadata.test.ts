import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the classes given new constructor parts on 7 Dec (the devices for an
 * acknowledgement, the console's public address for its agents' Access, the console's volume snapshots) declare their
 * constructor types even when those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./devices/devices-store.js', async (load) => ({ ...(await load<object>()), DevicesStore: undefined }));
vi.mock('./server-mode/public-address.js', async (load) => ({ ...(await load<object>()), PublicAddress: undefined }));
vi.mock('./server-mode/server-env.js', async (load) => ({ ...(await load<object>()), ServerSettings: undefined }));
vi.mock('./keys/key-source.js', async (load) => ({ ...(await load<object>()), KeySourceService: undefined }));
vi.mock('./store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));
vi.mock('./push/push-events.js', async (load) => ({ ...(await load<object>()), PushEvents: undefined }));

describe('the 7 Dec constructor parts’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { LocalController } = await import('./local/local.controller.js');
		const { DropletJobs } = await import('./servers/droplet-jobs.js');
		const { ConsoleSnapshots } = await import('./server-mode/console-snapshots.js');
		expect(types(LocalController).at(-1)).toBe(Object);
		expect(types(DropletJobs).at(-1)).toBe(Object);
		expect(types(ConsoleSnapshots)).toEqual([Object, Object, Object, Object]);
	}, 20_000);
});
