import type {
	DevicePlatform,
	PasskeyAssertion,
	PasskeyCreationOptions,
	PasskeyRegistration,
	PasskeyRequestOptions,
} from '@saha-textile/release-console-contracts';

/**
 * The browser's side of passkeys (Servers Anywhere brief D4): the console's JSON options become the binary ones
 * `navigator.credentials` takes, and its answers become JSON again. The device itself checks the face, finger or
 * screen lock; the console only ever sees a signature.
 */

export const fromBase64url = (text: string): Uint8Array<ArrayBuffer> => {
	const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
	const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
	return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export const toBase64url = (bytes: ArrayBuffer | Uint8Array): string => {
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	return btoa(String.fromCharCode(...view))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
};

const descriptors = (list: { id: string; transports?: string[] }[]): PublicKeyCredentialDescriptor[] =>
	list.map((d) => ({
		type: 'public-key',
		id: fromBase64url(d.id),
		...(d.transports ? { transports: d.transports as AuthenticatorTransport[] } : {}),
	}));

export function creationOptions(o: PasskeyCreationOptions): PublicKeyCredentialCreationOptions {
	return {
		challenge: fromBase64url(o.challenge),
		rp: o.rp,
		user: { id: fromBase64url(o.user.id), name: o.user.name, displayName: o.user.displayName },
		pubKeyCredParams: o.pubKeyCredParams,
		timeout: o.timeout,
		excludeCredentials: descriptors(o.excludeCredentials),
		authenticatorSelection: o.authenticatorSelection,
		attestation: o.attestation,
	};
}

export function requestOptions(o: PasskeyRequestOptions): PublicKeyCredentialRequestOptions {
	return {
		challenge: fromBase64url(o.challenge),
		rpId: o.rpId,
		timeout: o.timeout,
		userVerification: o.userVerification,
		allowCredentials: descriptors(o.allowCredentials),
	};
}

/** Words a refusal of the browser's own: cancelled, timed out, or not possible here. */
export function passkeyRefusal(err: unknown): string {
	const name = err instanceof DOMException || err instanceof Error ? err.name : '';
	if (name === 'NotAllowedError') return 'Not checked: cancelled or timed out. Try again, or use the PIN.';
	if (name === 'InvalidStateError') return 'This device has a passkey for the console already.';
	if (name === 'SecurityError') return 'Passkeys work only on the console’s own address.';
	return err instanceof Error && err.message ? err.message : 'The passkey did not answer.';
}

/** Makes this device's passkey (`navigator.credentials.create()`): the device asks for its face, finger or lock. */
export async function createPasskey(
	o: PasskeyCreationOptions,
	credentials: Pick<CredentialsContainer, 'create'> = navigator.credentials,
): Promise<PasskeyRegistration> {
	const made = (await credentials.create({ publicKey: creationOptions(o) })) as PublicKeyCredential | null;
	if (!made) throw new Error('The passkey did not answer.');
	const r = made.response as AuthenticatorAttestationResponse;
	return {
		id: made.id,
		rawId: toBase64url(made.rawId),
		type: 'public-key',
		response: {
			clientDataJSON: toBase64url(r.clientDataJSON),
			attestationObject: toBase64url(r.attestationObject),
			transports: typeof r.getTransports === 'function' ? r.getTransports() : [],
		},
	};
}

/** Asks this device's passkey to sign (`navigator.credentials.get()`): sign-in and the device check. */
export async function getPasskey(
	o: PasskeyRequestOptions,
	credentials: Pick<CredentialsContainer, 'get'> = navigator.credentials,
): Promise<PasskeyAssertion> {
	const got = (await credentials.get({ publicKey: requestOptions(o) })) as PublicKeyCredential | null;
	if (!got) throw new Error('The passkey did not answer.');
	const r = got.response as AuthenticatorAssertionResponse;
	return {
		id: got.id,
		rawId: toBase64url(got.rawId),
		type: 'public-key',
		response: {
			clientDataJSON: toBase64url(r.clientDataJSON),
			authenticatorData: toBase64url(r.authenticatorData),
			signature: toBase64url(r.signature),
			userHandle: r.userHandle ? toBase64url(r.userHandle) : null,
		},
	};
}

/** True when this device can check its owner itself (Face ID, Touch ID, Windows Hello, a fingerprint, the lock). */
export async function hasPlatformPasskey(
	scope: { PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable(): Promise<boolean> } } = globalThis,
): Promise<boolean> {
	try {
		return (await scope.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable()) ?? false;
	} catch {
		return false;
	}
}

/** This device as Devices and alerts lists it (D2.8), read from the browser when it is added. */
export interface DeviceGuess {
	name: string;
	platform: DevicePlatform;
	/** The way it checks you: "Face ID", "Touch ID", "Windows Hello", "Fingerprint", or "Passkey". */
	word: string;
}

function browserName(ua: string): string {
	if (/Edg\//.test(ua)) return 'Edge';
	if (/Firefox\//.test(ua)) return 'Firefox';
	if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
	if (/Safari\//.test(ua)) return 'Safari';
	return 'browser';
}

/**
 * Names this device the way the D2.8 table does: "iPhone · installed app", "Mac · Safari, in the Dock", "Windows PC ·
 * Edge app", "Pixel 9 · Chrome app", "Linux desktop · Chrome". `installed` is the app opened from its own icon.
 */
export function guessDevice(ua: string, installed: boolean, touchPoints = 0, model = ''): DeviceGuess {
	const browser = browserName(ua);
	const app = installed ? `${browser} app` : browser;
	if (/iPhone/.test(ua))
		return { name: `iPhone · ${installed ? 'installed app' : browser}`, platform: 'iphone', word: 'Face ID' };
	if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1))
		return { name: `iPad · ${installed ? 'installed app' : browser}`, platform: 'ipad', word: 'Touch ID' };
	if (/Android/.test(ua))
		return { name: `${model || 'Android phone'} · ${app}`, platform: 'android', word: 'Fingerprint' };
	if (/Windows/.test(ua)) return { name: `Windows PC · ${app}`, platform: 'windows', word: 'Windows Hello' };
	if (/Macintosh/.test(ua))
		return { name: `Mac · ${browser}${installed ? ', in the Dock' : ''}`, platform: 'mac', word: 'Touch ID' };
	if (/Linux|CrOS/.test(ua)) return { name: `Linux desktop · ${app}`, platform: 'linux', word: 'Passkey' };
	return { name: `This device · ${app}`, platform: 'other', word: 'Passkey' };
}

/** What D2.8's second column says: "Face ID · passkey", or the PIN where the device offers nothing to websites. */
export function proofWords(guess: DeviceGuess, passkey: boolean): string {
	if (passkey) return `${guess.word} · passkey`;
	return guess.platform === 'linux' ? 'Console PIN (no fingerprint offered to websites)' : 'Console PIN';
}
