import { type PushSubscriptionJson, pushSubscriptionSchema } from '@saha-textile/release-console-contracts';

import { fromBase64url } from './passkey-browser';

/** What push needs from the browser: its service worker and the alerts permission. */
export interface PushPlace {
	serviceWorker?: { ready: Promise<{ pushManager: Pick<PushManager, 'subscribe' | 'getSubscription'> }> };
	requestPermission?: () => Promise<NotificationPermission>;
}

/** This browser's push, as the console page sees it. */
export function pushPlace(): PushPlace {
	return {
		serviceWorker:
			'serviceWorker' in navigator && 'PushManager' in globalThis ? navigator.serviceWorker : undefined,
		requestPermission: 'Notification' in globalThis ? () => Notification.requestPermission() : undefined,
	};
}

/** Waits for the app's service worker (the installable app's, helper of every push), for at most `ms`. */
async function worker(place: PushPlace, ms: number) {
	if (!place.serviceWorker || !place.requestPermission)
		throw new Error(
			'This browser cannot receive push alerts here. On an iPhone, add the console to the Home Screen first.',
		);
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			place.serviceWorker.ready,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error('The app’s service worker is not running yet. Reload and try again.')),
					ms,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Turns push on in this browser (brief D5): asks for the alerts permission (straight from the tap, as Safari wants),
 * then subscribes with the console's public key. Answers the subscription to hand to the console.
 */
export async function subscribeHere(
	publicKey: string,
	place: PushPlace = pushPlace(),
	ms = 5000,
): Promise<PushSubscriptionJson> {
	const allowed = await place.requestPermission?.();
	if (allowed !== undefined && allowed !== 'granted')
		throw new Error('Alerts are blocked for the console in this browser’s settings.');
	const reg = await worker(place, ms);
	const sub = await reg.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: fromBase64url(publicKey),
	});
	return pushSubscriptionSchema.parse(sub.toJSON());
}

/** Turns push off in this browser too, when it is on. */
export async function unsubscribeHere(place: PushPlace = pushPlace(), ms = 5000): Promise<void> {
	const reg = await worker(place, ms);
	await (await reg.pushManager.getSubscription())?.unsubscribe();
}
