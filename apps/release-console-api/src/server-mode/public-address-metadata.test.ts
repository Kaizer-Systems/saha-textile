import { describe, expect, it, vi } from 'vitest';

/** As in controller-metadata.test.ts: the public address declares its constructor type even when the key source is missing. */
vi.mock('../keys/key-source.js', async (load) => ({ ...(await load<object>()), KeySourceService: undefined }));

describe('the public address’s metadata without its key source', () => {
	it('declares Object for the missing type', async () => {
		const { PublicAddress } = await import('./public-address.js');
		expect(Reflect.getMetadata('design:paramtypes', PublicAddress)).toEqual([Object]);
	});
});
