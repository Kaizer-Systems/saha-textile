import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the screen families' controller and service declare their constructor types even
 * when those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./families.service.js', async (load) => ({ ...(await load<object>()), FamiliesService: undefined }));
vi.mock('../products/products.service.js', async (load) => ({ ...(await load<object>()), ProductsService: undefined }));
vi.mock('../projects/vendor-reads.service.js', async (load) => ({
	...(await load<object>()),
	VendorReadsService: undefined,
}));
vi.mock('../agents/agent-registry.js', async (load) => ({ ...(await load<object>()), AgentRegistry: undefined }));
vi.mock('../local/local-alerts.js', async (load) => ({ ...(await load<object>()), LocalAlerts: undefined }));
vi.mock('../layouts/layouts.service.js', async (load) => ({ ...(await load<object>()), LayoutsService: undefined }));

describe('the screen families’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { FamiliesController } = await import('./families.controller.js');
		const { FamiliesService } =
			await vi.importActual<typeof import('./families.service.js')>('./families.service.js');
		expect(types(FamiliesController)).toEqual([Object]);
		expect(types(FamiliesService)).toEqual([Object, Object, Object, Object, Object]);
	});
});
