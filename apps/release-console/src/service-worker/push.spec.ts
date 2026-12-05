import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the service worker’s push part', () => {
	it('listens for pushes and taps as soon as the worker loads it', async () => {
		const types: string[] = [];
		vi.stubGlobal('self', { addEventListener: (type: string) => types.push(type) });
		vi.resetModules();
		await import('./push');
		expect(types).toEqual(['push', 'notificationclick']);
	});
});
