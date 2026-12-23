import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: Run › Layout's controller and service declare their constructor types even when
 * those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./layouts.service.js', async (load) => ({ ...(await load<object>()), LayoutsService: undefined }));
vi.mock('../projects/projects.service.js', async (load) => ({ ...(await load<object>()), ProjectsService: undefined }));
vi.mock('../lock/lock.service.js', async (load) => ({ ...(await load<object>()), LockService: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));
vi.mock('../agents/agent-registry.js', async (load) => ({ ...(await load<object>()), AgentRegistry: undefined }));
vi.mock('../runner/runner-client.js', async (load) => ({ ...(await load<object>()), RunnerClient: undefined }));
vi.mock('./layout-planner.js', async (load) => ({ ...(await load<object>()), LayoutPlanner: undefined }));
vi.mock('../server-mode/infisical-identity.js', async (load) => ({
	...(await load<object>()),
	InfisicalIdentity: undefined,
}));
vi.mock('../push/push-events.js', async (load) => ({ ...(await load<object>()), PushEvents: undefined }));
vi.mock('../keys/key-source.js', async (load) => ({ ...(await load<object>()), KeySourceService: undefined }));

describe('Run › Layout’s metadata without what it is given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { LayoutsController } = await import('./layouts.controller.js');
		const { LayoutsService } = await vi.importActual<typeof import('./layouts.service.js')>('./layouts.service.js');
		expect(types(LayoutsController)).toEqual([Object]);
		expect(types(LayoutsService)).toEqual([Object, Object, Object, Object, Object]);
		const { LayoutPlanner } = await vi.importActual<typeof import('./layout-planner.js')>('./layout-planner.js');
		expect(types(LayoutPlanner)).toEqual([Object, Object]);
		const { LayoutSettle } = await import('./layout-settle.js');
		expect(types(LayoutSettle)).toEqual([Object, Object]);
		const { MoveWatch } = await import('./move-watch.js');
		expect(types(MoveWatch)).toEqual([Object, Object, Object, Object, Object]);
	});
});
