import { describe, expect, it, vi } from 'vitest';

import {
	ACTION_TITLES,
	type NotificationClickLike,
	type PushEventLike,
	type PushWorkerScope,
	type ShownNotification,
	type WindowClient,
	installPushHandlers,
	onClick,
	onPush,
} from './push-handler';

import type { PushMessage } from '@saha-textile/release-console-contracts';

const SHOW: PushMessage = {
	v: 1,
	kind: 'show',
	tag: 'alert-1042',
	title: 'Production · warning',
	body: 'A container is near its memory limit.',
	level: 'warning',
	url: '/p/saha-textile/r/saha-textile/alerts?alert=1042',
	actions: ['acknowledge', 'open', 'snooze'],
	token: 'token-of-this-alert-for-this-device',
	badge: 1,
	quiet: false,
};

/** A service worker's scope, answered in memory. */
function scope(windows: WindowClient[] = [], answer: Response | Error = new Response(null, { status: 200 })) {
	const shown: { title: string; options: Record<string, unknown> }[] = [];
	const closed: string[] = [];
	const listeners: Record<string, (e: never) => void> = {};
	const notification = (tag: string): ShownNotification => ({ tag, data: null, close: () => closed.push(tag) });
	const s: PushWorkerScope & { fetch: ReturnType<typeof vi.fn> } = {
		registration: {
			showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
				shown.push({ title, options });
			}),
			getNotifications: vi.fn(async (filter?: { tag?: string }) => [notification(filter?.tag ?? '')]),
		},
		clients: {
			matchAll: vi.fn(async () => windows),
			openWindow: vi.fn(async () => undefined),
		},
		navigator: { setAppBadge: vi.fn(async () => undefined), clearAppBadge: vi.fn(async () => undefined) },
		location: { origin: 'https://console.sahatextile.com' },
		fetch: vi.fn(async () => {
			if (answer instanceof Error) throw answer;
			return answer;
		}),
		addEventListener: vi.fn((type: string, l: (e: never) => void) => {
			listeners[type] = l;
		}) as PushWorkerScope['addEventListener'],
	};
	return { s, shown, closed, listeners };
}

const click = (action: string, data: unknown): NotificationClickLike & { closed: () => boolean } => {
	let closed = false;
	return {
		action,
		notification: { tag: 'alert-1042', data, close: () => (closed = true) },
		waitUntil: () => undefined,
		closed: () => closed,
	};
};

describe('a push arriving (P11, P14)', () => {
	it('shows one notification per alert, with its buttons where the system draws them, and counts on the icon', async () => {
		const t = scope();
		await onPush(t.s, SHOW);
		expect(t.shown[0]).toEqual({
			title: 'Production · warning',
			options: {
				body: 'A container is near its memory limit.',
				tag: 'alert-1042',
				renotify: true,
				requireInteraction: false,
				silent: false,
				data: { url: SHOW.url, token: SHOW.token },
				actions: [
					{ action: 'acknowledge', title: 'Acknowledge' },
					{ action: 'open', title: 'Open' },
					{ action: 'snooze', title: 'Snooze 1 h' },
				],
			},
		});
		expect(t.s.navigator.setAppBadge).toHaveBeenCalledWith(1);
		await onPush(t.s, { ...SHOW, level: 'critical', badge: 0 });
		expect(t.shown[1]?.options['requireInteraction']).toBe(true);
		expect(t.s.navigator.clearAppBadge).toHaveBeenCalled();
		expect(ACTION_TITLES.snooze).toBe('Snooze 1 h');
	});

	it('clears an ended alert everywhere, or replaces it quietly where the system must show something', async () => {
		const t = scope();
		await onPush(t.s, { ...SHOW, kind: 'clear', quiet: false, badge: 0 });
		expect(t.closed).toEqual(['alert-1042']);
		expect(t.shown).toEqual([]);
		await onPush(t.s, { ...SHOW, kind: 'clear', title: 'Production · resolved', quiet: true });
		expect(t.shown[0]).toMatchObject({
			title: 'Production · resolved',
			options: { silent: true, tag: 'alert-1042' },
		});
	});

	it('still shows something for a push it cannot read, and lives without an icon count', async () => {
		const t = scope();
		installPushHandlers(t.s);
		const waits: Promise<unknown>[] = [];
		const push = (data: PushEventLike['data']) =>
			(t.listeners['push'] as (e: PushEventLike) => void)({ data, waitUntil: (p) => waits.push(p) });
		push({ json: () => ({ v: 2 }) });
		push(null);
		push({
			json: () => {
				throw new Error('not json');
			},
		});
		push({ json: () => SHOW });
		await Promise.all(waits);
		expect(t.shown.map((n) => n.title)).toEqual([
			'Release Console',
			'Release Console',
			'Release Console',
			'Production · warning',
		]);
		const bare = scope();
		bare.s.navigator = {};
		await onPush(bare.s, SHOW);
		bare.s.navigator = { setAppBadge: async () => Promise.reject(new Error('no badge')) };
		await expect(onPush(bare.s, SHOW)).resolves.toBeUndefined();
	});
});

describe('a tap or a button', () => {
	it('acknowledges or snoozes from the notification itself, with that push’s token', async () => {
		const t = scope();
		const e = click('acknowledge', { url: SHOW.url, token: SHOW.token });
		await onClick(t.s, e, 'http://127.0.0.1:4410');
		expect(e.closed()).toBe(true);
		expect(t.s.fetch).toHaveBeenCalledWith(
			'http://127.0.0.1:4410/api/push/act',
			expect.objectContaining({ method: 'POST' }),
		);
		expect(JSON.parse((t.s.fetch.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
			token: SHOW.token,
			action: 'acknowledge',
		});
		expect(t.s.clients.openWindow).not.toHaveBeenCalled();
		await onClick(t.s, click('snooze', { url: SHOW.url, token: SHOW.token }), '');
		expect(t.s.fetch).toHaveBeenLastCalledWith('/api/push/act', expect.anything());
	});

	it('opens the alert when the button is refused or unreachable, and on a plain tap', async () => {
		const refused = scope([], new Response(null, { status: 403 }));
		await onClick(refused.s, click('acknowledge', { url: SHOW.url, token: SHOW.token }), '');
		expect(refused.s.clients.openWindow).toHaveBeenCalledWith(`https://console.sahatextile.com${SHOW.url}`);
		const offline = scope([], new Error('offline'));
		await onClick(offline.s, click('snooze', { url: SHOW.url, token: SHOW.token }), '');
		expect(offline.s.clients.openWindow).toHaveBeenCalled();
		const noToken = scope();
		await onClick(noToken.s, click('acknowledge', { url: SHOW.url, token: null }), '');
		expect(noToken.s.fetch).not.toHaveBeenCalled();
		const odd = scope();
		await onClick(odd.s, click('', null), '');
		expect(odd.s.clients.openWindow).toHaveBeenCalledWith('https://console.sahatextile.com/');
		await onClick(odd.s, click('open', { url: 7, token: 7 }), '');
		expect(odd.s.clients.openWindow).toHaveBeenLastCalledWith('https://console.sahatextile.com/');
	});

	it('brings the open app forward and takes it to the alert', async () => {
		const win = {
			url: 'https://console.sahatextile.com/',
			focus: vi.fn(async () => undefined),
			navigate: vi.fn(async () => undefined),
		};
		const t = scope([win]);
		installPushHandlers(t.s, '');
		const waits: Promise<unknown>[] = [];
		(t.listeners['notificationclick'] as (e: NotificationClickLike) => void)({
			...click('open', { url: SHOW.url, token: SHOW.token }),
			waitUntil: (p) => waits.push(p),
		});
		await Promise.all(waits);
		expect(win.focus).toHaveBeenCalled();
		expect(win.navigate).toHaveBeenCalledWith(`https://console.sahatextile.com${SHOW.url}`);
		const noNavigate = { url: 'x', focus: vi.fn(async () => undefined) };
		await onClick(scope([noNavigate]).s, click('open', { url: '/', token: null }), '');
		expect(noNavigate.focus).toHaveBeenCalled();
	});
});
