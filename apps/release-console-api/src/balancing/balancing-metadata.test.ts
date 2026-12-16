import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: Nest reads the controllers' constructor types from decorator metadata, written as
 * `typeof X === "undefined" ? Object : X`. Loaded with their services missing, as a module cycle would leave them,
 * Load balancing's and Scaling's controllers fall back to Object instead of failing.
 */
vi.mock('./balancing.service.js', async (load) => ({ ...(await load<object>()), BalancingService: undefined }));
vi.mock('../scaling/scaling.service.js', async (load) => ({ ...(await load<object>()), ScalingService: undefined }));

describe('Load balancing’s and Scaling’s controllers without their services', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { BalancingController } = await import('./balancing.controller.js');
		const { ScalingController } = await import('../scaling/scaling.controller.js');
		expect(types(BalancingController)).toEqual([Object]);
		expect(types(ScalingController)).toEqual([Object]);
	}, 20_000);
});
