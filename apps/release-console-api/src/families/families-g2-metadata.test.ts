import { describe, expect, it, vi } from 'vitest';

/**
 * As in families-metadata.test.ts: the round of 7 December's family reads declare their constructor types even when
 * those classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('./families-g2.service.js', async (load) => ({ ...(await load<object>()), FamiliesG2Service: undefined }));
vi.mock('../products/products.service.js', async (load) => ({ ...(await load<object>()), ProductsService: undefined }));

describe('the 7 Dec family reads’ metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { FamiliesG2Controller } = await import('./families-g2.controller.js');
		const { FamiliesG2Service } =
			await vi.importActual<typeof import('./families-g2.service.js')>('./families-g2.service.js');
		expect(types(FamiliesG2Controller)).toEqual([Object]);
		expect(types(FamiliesG2Service)).toEqual([Object]);
	}, 20_000);
});
