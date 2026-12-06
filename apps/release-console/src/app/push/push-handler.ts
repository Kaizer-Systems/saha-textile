// The push contract's own path, not the package index: the worker then carries this one schema and the few zod/mini
// pieces it uses (vite.config.ts builds it from the contract's source), not every contract and the whole of zod.
import {
	type PushAction,
	type PushMessage,
	pushMessageSchema,
} from '@saha-textile/release-console-contracts/push-message';

/**
 * The service worker's push part (Servers Anywhere brief D5; phone P11, P14). The installable app's service worker
 * includes it through `src/service-worker/push.ts`:
 *
 *     import { installPushHandlers } from '../app/push/push-handler';
 *     installPushHandlers(self);
 *
 * One alert is one notification: its tag replaces an earlier one, a clear removes it, Acknowledge and Snooze act from
 * the notification itself where the system shows buttons (Android, Windows, Chrome on a Mac), and a tap opens that
 * alert in the app. The words come generic from the console; nothing is stored here.
 */

/** The few parts of the service worker's scope this uses, so it is typed without the WebWorker library. */
export interface ShownNotification {
	tag: string;
	data: unknown;
	close(): void;
}
export interface WindowClient {
	url: string;
	focus(): Promise<unknown>;
	navigate?(url: string): Promise<unknown>;
}
export interface PushWorkerScope {
	registration: {
		showNotification(title: string, options: Record<string, unknown>): Promise<void>;
		getNotifications(filter?: { tag?: string }): Promise<ShownNotification[]>;
	};
	clients: {
		matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>;
		openWindow(url: string): Promise<unknown>;
	};
	navigator: { setAppBadge?(count: number): Promise<void>; clearAppBadge?(): Promise<void> };
	location: { origin: string };
	fetch(url: string, init: RequestInit): Promise<Response>;
	addEventListener(type: 'push', listener: (event: PushEventLike) => void): void;
	addEventListener(type: 'notificationclick', listener: (event: NotificationClickLike) => void): void;
}
export interface PushEventLike {
	data: { json(): unknown } | null;
	waitUntil(work: Promise<unknown>): void;
}
export interface NotificationClickLike {
	action: string;
	notification: ShownNotification;
	waitUntil(work: Promise<unknown>): void;
}

/** The buttons' words (Android writes them in capitals, as P14 draws). */
export const ACTION_TITLES: Record<PushAction, string> = {
	acknowledge: 'Acknowledge',
	open: 'Open',
	snooze: 'Snooze 1 h',
};

/** What a notification keeps for its tap and its buttons. */
interface Kept {
	url: string;
	token: string | null;
}

/** A push this worker cannot read still shows something (browsers require it), and sends to the console. */
const UNREADABLE: PushMessage = {
	v: 1,
	kind: 'show',
	tag: 'release-console',
	title: 'Release Console',
	body: 'Open the console to see what changed.',
	level: 'info',
	url: '/',
	actions: [],
	token: null,
	badge: 0,
	quiet: false,
};

function readMessage(event: PushEventLike): PushMessage {
	try {
		const parsed = pushMessageSchema.safeParse(event.data?.json());
		return parsed.success ? parsed.data : UNREADABLE;
	} catch {
		return UNREADABLE;
	}
}

async function badge(scope: PushWorkerScope, count: number): Promise<void> {
	try {
		if (count > 0) await scope.navigator.setAppBadge?.(count);
		else await scope.navigator.clearAppBadge?.();
	} catch {
		/* the app icon's count is a nicety; a system without it still shows the alert */
	}
}

/** Shows, replaces or clears one alert's notification. */
export async function onPush(scope: PushWorkerScope, m: PushMessage): Promise<void> {
	const kept: Kept = { url: m.url, token: m.token };
	if (m.kind === 'clear') {
		for (const n of await scope.registration.getNotifications({ tag: m.tag })) n.close();
		// Where the system must show something for every push, the ended alert is replaced quietly instead.
		if (m.quiet)
			await scope.registration.showNotification(m.title, { body: m.body, tag: m.tag, silent: true, data: kept });
	} else {
		await scope.registration.showNotification(m.title, {
			body: m.body,
			tag: m.tag,
			// A repeat that changed (a warning turned critical) alerts again; it still replaces the earlier one.
			renotify: true,
			requireInteraction: m.level === 'critical',
			silent: m.quiet,
			data: kept,
			actions: m.actions.map((action) => ({ action, title: ACTION_TITLES[action] })),
		});
	}
	await badge(scope, m.badge);
}

/** Opens a page of the app: the open window when there is one, else a new one. */
async function openPage(scope: PushWorkerScope, url: string): Promise<void> {
	const target = new URL(url, scope.location.origin).href;
	const [open] = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
	if (!open) {
		await scope.clients.openWindow(target);
		return;
	}
	await open.focus();
	await open.navigate?.(target);
}

/**
 * A tap or a button. Acknowledge and Snooze 1 h act at once with the push's own token (no device check, D5); if that
 * is refused (an old button, a console restarted since), the alert opens instead. Anything else opens the alert.
 */
export async function onClick(scope: PushWorkerScope, event: NotificationClickLike, apiBase: string): Promise<void> {
	event.notification.close();
	const raw = event.notification.data as Partial<Kept> | null;
	const kept: Kept = {
		url: typeof raw?.url === 'string' ? raw.url : '/',
		token: typeof raw?.token === 'string' ? raw.token : null,
	};
	if ((event.action === 'acknowledge' || event.action === 'snooze') && kept.token) {
		const done = await scope
			.fetch(`${apiBase}/api/push/act`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ token: kept.token, action: event.action }),
				credentials: 'same-origin',
			})
			.then((res) => res.ok)
			.catch(() => false);
		if (done) return;
	}
	await openPage(scope, kept.url);
}

/** Listens for pushes and taps. `apiBase` is where the console's API answers (the app's own address on a server). */
export function installPushHandlers(scope: PushWorkerScope, apiBase = ''): void {
	scope.addEventListener('push', (event) => event.waitUntil(onPush(scope, readMessage(event))));
	scope.addEventListener('notificationclick', (event) => event.waitUntil(onClick(scope, event, apiBase)));
}
