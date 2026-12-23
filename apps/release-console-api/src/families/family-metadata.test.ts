import { describe, expect, it, vi } from 'vitest';

/**
 * As families-metadata.test.ts: the remaining families' controller and services declare their constructor types even
 * when those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./family-reads.js', async (load) => ({ ...(await load<object>()), FamilyReads: undefined }));
vi.mock('./family-checks.js', async (load) => ({ ...(await load<object>()), FamilyChecks: undefined }));
vi.mock('../projects/projects.service.js', async (load) => ({ ...(await load<object>()), ProjectsService: undefined }));
vi.mock('../projects/vendor-reads.service.js', async (load) => ({
	...(await load<object>()),
	VendorReadsService: undefined,
}));
vi.mock('../runner/runner-client.js', async (load) => ({ ...(await load<object>()), RunnerClient: undefined }));
vi.mock('../agents/agent-registry.js', async (load) => ({ ...(await load<object>()), AgentRegistry: undefined }));
vi.mock('../local/local-alerts.js', async (load) => ({ ...(await load<object>()), LocalAlerts: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));

describe('the remaining families’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { FamilyReadsController } = await import('./family-reads.controller.js');
		const { FamilyReads } = await vi.importActual<typeof import('./family-reads.js')>('./family-reads.js');
		const { FamilyChecks } = await vi.importActual<typeof import('./family-checks.js')>('./family-checks.js');
		expect(types(FamilyReadsController)).toEqual([Object]);
		expect(types(FamilyReads)).toEqual([Object, Object, Object, Object, Object, Object]);
		expect(types(FamilyChecks)).toEqual([Object, Object, Object, Object, Object]);
		// Importing the API's modules whole takes several seconds on a busy machine.
	}, 30_000);
});
