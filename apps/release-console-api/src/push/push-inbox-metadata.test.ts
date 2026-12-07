import { describe, expect, it, vi } from 'vitest';

/** As ../controller-metadata.test.ts: the inbox route with its store missing, as a module cycle would leave it. */
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));

describe('the inbox route without what it is given', () => {
	it('declares Object for the missing store', async () => {
		const { PushInboxController } = await import('./push-inbox.controller.js');
		expect(Reflect.getMetadata('design:paramtypes', PushInboxController)).toEqual([Object]);
	});
});
