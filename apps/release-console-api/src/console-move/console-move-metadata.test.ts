import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the move's controller and service declare their constructor types even when
 * those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./console-move.service.js', async (load) => ({ ...(await load<object>()), ConsoleMove: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));
vi.mock('../lock/lock.service.js', async (load) => ({ ...(await load<object>()), LockService: undefined }));
vi.mock('../agents/agent-registry.js', async (load) => ({ ...(await load<object>()), AgentRegistry: undefined }));
vi.mock('../server-mode/server-env.js', async (load) => ({ ...(await load<object>()), ServerSettings: undefined }));
vi.mock('../server-mode/public-address.js', async (load) => ({ ...(await load<object>()), PublicAddress: undefined }));

describe('the move’s metadata without what it is given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { ConsoleMoveController } = await import('./console-move.controller.js');
		const { ConsoleMove } =
			await vi.importActual<typeof import('./console-move.service.js')>('./console-move.service.js');
		expect(types(ConsoleMoveController)).toEqual([Object]);
		expect(types(ConsoleMove)).toEqual([Object, Object, Object, Object, Object]);
	});
});
