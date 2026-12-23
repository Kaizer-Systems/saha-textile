import { afterEach, describe, expect, it, vi } from 'vitest';

import { type PushPlace, pushPlace, subscribeHere, unsubscribeHere } from './push-browser';

const KEY = 'B'.repeat(87);
const JSON_SUB = {
	endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
	expirationTime: null,
	keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
};

function place(over: Partial<PushPlace> = {}, sub: object = JSON_SUB) {
	const unsubscribe = vi.fn(async () => true);
	const pushManager = {
		subscribe: vi.fn(async () => ({ toJSON: () => sub }) as unknown as PushSubscription),
		getSubscription: vi.fn(async () => ({ unsubscribe }) as unknown as PushSubscription),
	};
	return {
		place: {
			serviceWorker: { ready: Promise.resolve({ pushManager }) },
			requestPermission: vi.fn(async (): Promise<NotificationPermission> => 'granted'),
			...over,
		},
		pushManager,
		unsubscribe,
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe('turning push on in this browser (D5)', () => {
	it('asks for the alerts permission, then subscribes with the console’s key', async () => {
		const p = place();
		expect(await subscribeHere(KEY, p.place)).toEqual(JSON_SUB);
		expect(p.place.requestPermission).toHaveBeenCalled();
		expect(p.pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
	});

	it('says why it cannot: blocked alerts, no service worker yet, or a browser without push', async () => {
		await expect(subscribeHere(KEY, place({ requestPermission: async () => 'denied' }).place)).rejects.toThrow(
			/blocked/,
		);
		await expect(subscribeHere(KEY, { requestPermission: async () => 'granted' })).rejects.toThrow(/Home Screen/);
		await expect(subscribeHere(KEY, {})).rejects.toThrow(/Home Screen/);
		vi.useFakeTimers();
		const stuck = subscribeHere(KEY, place({ serviceWorker: { ready: new Promise(() => undefined) } }).place, 5000);
		const caught = stuck.catch((e: Error) => e.message);
		await vi.advanceTimersByTimeAsync(5000);
		expect(await caught).toMatch(/not running yet/);
		vi.useRealTimers();
		await expect(subscribeHere(KEY, place({}, { endpoint: 'https://evil.test/' }).place)).rejects.toThrow();
	});

	it('turns push off in this browser too', async () => {
		const p = place();
		await unsubscribeHere(p.place);
		expect(p.unsubscribe).toHaveBeenCalled();
		p.pushManager.getSubscription.mockResolvedValueOnce(null as unknown as PushSubscription);
		await expect(unsubscribeHere(p.place)).resolves.toBeUndefined();
	});

	it('finds the browser’s own service worker and permission where they exist', () => {
		expect(pushPlace()).toEqual({ serviceWorker: undefined, requestPermission: undefined });
		const requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
		vi.stubGlobal('Notification', { requestPermission });
		vi.stubGlobal('PushManager', class {});
		Object.defineProperty(navigator, 'serviceWorker', {
			value: { ready: Promise.resolve({}) },
			configurable: true,
		});
		const found = pushPlace();
		expect(found.serviceWorker).toBe(navigator.serviceWorker);
		void found.requestPermission?.();
		expect(requestPermission).toHaveBeenCalled();
		vi.unstubAllGlobals();
		Reflect.deleteProperty(navigator, 'serviceWorker');
		expect(subscribeHere).toBeTypeOf('function');
	});
});
