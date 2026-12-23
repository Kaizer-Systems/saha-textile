import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the server-only parts declare their constructor types even when those classes
 * are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./server-env.js', async (load) => ({ ...(await load<object>()), ServerSettings: undefined }));
vi.mock('./infisical-identity.js', async (load) => ({ ...(await load<object>()), InfisicalIdentity: undefined }));
vi.mock('../runner/runner-client.js', async (load) => ({ ...(await load<object>()), RunnerClient: undefined }));

describe('the server-only parts’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { AccessCheck } = await import('./access-check.js');
		const { FleetRemote } = await import('./fleet-remote.js');
		const { ConsoleModeController } = await import('./console-mode.controller.js');
		const { KeySourceService } = await import('../keys/key-source.js');
		const { InfisicalIdentity } =
			await vi.importActual<typeof import('./infisical-identity.js')>('./infisical-identity.js');
		expect(types(AccessCheck)).toEqual([Object]);
		expect(types(FleetRemote)).toEqual([Object]);
		expect(types(InfisicalIdentity)).toEqual([Object]);
		expect(types(ConsoleModeController)).toEqual([Object, Object]);
		expect(types(KeySourceService)).toEqual([Object]);
	});
});
