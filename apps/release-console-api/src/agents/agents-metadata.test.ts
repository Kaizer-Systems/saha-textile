import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the agents' controller and registry declare their constructor types
 * even when those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./agent-registry.js', async (load) => ({ ...(await load<object>()), AgentRegistry: undefined }));
vi.mock('../lock/lock.service.js', async (load) => ({ ...(await load<object>()), LockService: undefined }));
vi.mock('../runner/runner-client.js', async (load) => ({ ...(await load<object>()), RunnerClient: undefined }));
vi.mock('../projects/projects.service.js', async (load) => ({ ...(await load<object>()), ProjectsService: undefined }));
vi.mock('../server-mode/fleet-remote.js', async (load) => ({ ...(await load<object>()), FleetRemote: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));
vi.mock('@nestjs/core', async (load) => ({ ...(await load<object>()), HttpAdapterHost: undefined }));
vi.mock('../server-mode/access-check.js', async (load) => ({ ...(await load<object>()), AccessCheck: undefined }));
vi.mock('../server-mode/server-env.js', async (load) => ({ ...(await load<object>()), ServerSettings: undefined }));
vi.mock('../server-mode/infisical-identity.js', async (load) => ({
	...(await load<object>()),
	InfisicalIdentity: undefined,
}));
vi.mock('../layouts/layout-planner.js', async (load) => ({ ...(await load<object>()), LayoutPlanner: undefined }));

describe('the agents’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { AgentsController } = await import('./agents.controller.js');
		const { AgentRegistry } = await vi.importActual<typeof import('./agent-registry.js')>('./agent-registry.js');
		expect(types(AgentsController)).toEqual([
			Object,
			Object,
			Object,
			Object,
			Object,
			Object,
			Object,
			Object,
			Object,
		]);
		expect(types(AgentRegistry)).toEqual([Object]);
		const { AgentSockets } = await import('./agent-sockets.js');
		expect(types(AgentSockets)).toEqual([Object, Object, Object]);
	});
});
