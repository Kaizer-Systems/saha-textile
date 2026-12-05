import { randomBytes } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException,
	UnauthorizedException,
} from '@nestjs/common';
import {
	type AddDevice,
	type CreationTicket,
	type Device,
	type DevicesView,
	type PasskeyAssertion,
	type PasskeySignInAnswer,
	type RequestTicket,
	type SignInHint,
} from '@saha-textile/release-console-contracts';

import { type DeviceRow, DevicesStore } from './devices-store.js';
import {
	type NewPasskey,
	PASSKEY_ALGORITHMS,
	PasskeyError,
	type RelyingParty,
	relyingParty,
	verifyAssertion,
	verifyRegistration,
} from './webauthn.js';
import { LockService } from '../lock/lock.service.js';
import { PushService } from '../push/push.service.js';
import { ConsoleStore } from '../store/console-store.js';

/** A passkey request is answered within 2 minutes, once. */
export const CEREMONY_SECONDS = 120;
/** At most this many requests wait at a time; the oldest goes first. */
export const MAX_PENDING = 64;

type Purpose = 'add' | 'sign-in' | 'check';
interface Pending {
	purpose: Purpose;
	challenge: string;
	/** The session that asked (adding and checking); null for signing in. */
	session: string | null;
	/** The device whose passkey is asked for (a check, or a sign-in on a known device). */
	device: string | null;
	until: number;
}

const descriptor = (d: DeviceRow) => ({
	type: 'public-key' as const,
	id: d.credentialId as string,
	...(d.transports.length ? { transports: d.transports } : {}),
});

/**
 * Devices and their passkeys (Servers Anywhere brief D4, D2.8). Each device gets its own passkey, added from a
 * session that is already signed in and confirmed with the device check; it then signs in by itself (12 hours) and
 * approves each change with its face, finger or screen lock. A device with nothing better uses the console PIN.
 * Removing a device ends its passkey, its sessions and its push at once.
 */
@Injectable()
export class DevicesService {
	private readonly pending = new Map<string, Pending>();
	private readonly rp: RelyingParty = relyingParty(process.env);

	constructor(
		private readonly devices: DevicesStore,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly push: PushService,
	) {
		// "Last used" says what a device last approved (D2.8).
		lock.onConfirmed((device, what) => {
			if (device) devices.touch(device, what);
		});
	}

	/** Every device and the push settings, for the device asking. */
	view(session: string | undefined): DevicesView {
		const current = this.lock.deviceOf(session);
		return {
			devices: this.devices.all().map((d) => DevicesStore.view(d, current)),
			push: {
				available: this.push.keys() !== null,
				publicKey: this.push.keys()?.publicKey ?? null,
				quiet: this.devices.quiet(),
				showNames: this.devices.showNames(),
			},
		};
	}

	/** What the lock screen offers a device it knows by id: its passkey, and when it last signed in. */
	hint(id: string): SignInHint {
		const d = this.devices.get(id);
		return {
			passkey: !!d?.credentialId,
			name: d?.name ?? null,
			proof: d?.proof ?? null,
			platform: d?.platform ?? null,
			lastSignIn: d?.lastSignIn ?? null,
		};
	}

	private issue(
		purpose: Purpose,
		session: string | null,
		device: string | null,
	): { ticket: string; challenge: string } {
		const now = Date.now();
		for (const [k, p] of this.pending) if (p.until < now) this.pending.delete(k);
		while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);
		const ticket = randomBytes(24).toString('base64url');
		const challenge = randomBytes(32).toString('base64url');
		this.pending.set(ticket, { purpose, challenge, session, device, until: now + CEREMONY_SECONDS * 1000 });
		return { ticket, challenge };
	}

	/** Takes a waiting request once: it must be of this kind, for this session, and not expired. */
	private take(ticket: string, purpose: Purpose, session: string | null): Pending {
		const p = this.pending.get(ticket);
		this.pending.delete(ticket);
		if (!p || p.purpose !== purpose || p.session !== session || p.until < Date.now())
			throw new BadRequestException('This passkey request has expired. Try again.');
		return p;
	}

	/** Words a passkey's refusal as a 403, so the session that asked stays open. */
	private checked<T>(run: () => T): T {
		try {
			return run();
		} catch (err) {
			if (err instanceof PasskeyError) throw new ForbiddenException(err.message);
			throw err;
		}
	}

	/**
	 * What this device's browser needs to make its passkey. Each device's passkey gets its own user handle, so a
	 * passkey synced to another device of the same account (iCloud Keychain, Google Password Manager) never replaces
	 * one already listed.
	 */
	addOptions(session: string, name: string): CreationTicket {
		const { ticket, challenge } = this.issue('add', session, null);
		return {
			ticket,
			options: {
				challenge,
				rp: { id: this.rp.rpId, name: 'Release Console' },
				user: {
					id: randomBytes(16).toString('base64url'),
					name: `owner · ${name}`,
					displayName: `Release Console · ${name}`,
				},
				pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
				timeout: CEREMONY_SECONDS * 1000,
				excludeCredentials: [],
				authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
				attestation: 'none',
			},
		};
	}

	/** Adds this device: with its new passkey, or with none (it uses the PIN). Confirmed with the device check. */
	add(session: string, input: AddDevice): Device {
		let passkey: NewPasskey | null = null;
		if (input.passkey) {
			const { credential, ticket } = input.passkey;
			const p = this.take(ticket, 'add', session);
			passkey = this.checked(() => verifyRegistration(credential, p.challenge, this.rp));
			if (this.devices.byCredential(passkey.credentialId))
				throw new ConflictException('This passkey is listed already.');
		}
		this.lock.confirm(session, input.pin, 'add a device');
		const now = new Date().toISOString();
		const row = this.devices.insert({
			name: input.name,
			proof: input.proof,
			platform: input.platform,
			credentialId: passkey?.credentialId ?? null,
			publicKey: passkey?.publicKey ?? null,
			alg: passkey?.alg ?? null,
			signCount: passkey?.signCount ?? 0,
			transports: passkey?.transports ?? [],
			createdAt: now,
			lastUsedAt: now,
		});
		this.lock.bind(session, row.id);
		this.store.audit(null, 'device-added', `${row.name} · ${row.proof}`);
		void this.push.deviceAdded(row);
		return DevicesStore.view(row, row.id);
	}

	/** Removes a device: its passkey, its sessions and its push end at once. */
	remove(session: string, id: string, pin: string): void {
		const d = this.devices.get(id);
		if (!d) throw new NotFoundException('No such device.');
		this.lock.confirm(session, pin, `remove the device ${d.name}`);
		this.devices.remove(id);
		this.push.forget(id);
		this.lock.endDevice(id);
		this.store.audit(null, 'device-removed', `${d.name} · its passkey, sessions and push ended`);
	}

	/** A device that signed in with the PIN says which it is: its session is tied to it and it shows as used. */
	seen(session: string, id: string): void {
		if (!this.devices.get(id)) throw new NotFoundException('No such device.');
		this.lock.bind(session, id);
		this.devices.touch(id, null);
	}

	/** The lock screen's passkey: this device's own when it is known, else any of the console's (or a phone's). */
	signInOptions(device: string | null): RequestTicket {
		const d = device ? this.devices.get(device) : null;
		const own = d?.credentialId ? d : null;
		const { ticket, challenge } = this.issue('sign-in', null, own?.id ?? null);
		return {
			ticket,
			options: {
				challenge,
				rpId: this.rp.rpId,
				timeout: CEREMONY_SECONDS * 1000,
				userVerification: 'required',
				allowCredentials: own ? [descriptor(own)] : [],
			},
		};
	}

	/** Signs in with a listed passkey: a session of 12 hours, tied to its device. */
	signIn(ticket: string, credential: PasskeyAssertion): PasskeySignInAnswer {
		const p = this.take(ticket, 'sign-in', null);
		if (this.lock.status(undefined).lockedUntil) throw new ForbiddenException('Locked after too many wrong tries.');
		const d = this.devices.byCredential(credential.rawId);
		if (!d?.publicKey || (p.device && p.device !== d.id))
			throw new UnauthorizedException('This passkey is not listed in Devices and alerts.');
		let signCount: number;
		try {
			signCount = verifyAssertion(credential, p.challenge, this.rp, {
				publicKey: d.publicKey,
				alg: d.alg as number,
				signCount: d.signCount,
			}).signCount;
		} catch (err) {
			this.store.audit(null, 'unlock-failed', `A passkey sign-in on ${d.name} was refused`);
			throw new UnauthorizedException((err as Error).message);
		}
		this.devices.signedIn(d.id, signCount);
		const session = this.lock.open('passkey', d.id);
		this.store.audit(null, 'unlock', `The console was unlocked with the passkey of ${d.name}`);
		return { session, device: d.id };
	}

	/** A device check for one change: this device's passkey, asked for by this session. */
	checkOptions(session: string, device: string): RequestTicket {
		const d = this.devices.get(device);
		if (!d?.credentialId) throw new NotFoundException('This device has no passkey. Use the console PIN.');
		const { ticket, challenge } = this.issue('check', session, d.id);
		return {
			ticket,
			options: {
				challenge,
				rpId: this.rp.rpId,
				timeout: CEREMONY_SECONDS * 1000,
				userVerification: 'required',
				allowCredentials: [descriptor(d)],
			},
		};
	}

	/** The passkey's answer to a device check, swapped for the one-time code the change then sends as its PIN. */
	check(session: string, ticket: string, credential: PasskeyAssertion): string {
		const p = this.take(ticket, 'check', session);
		const d = this.devices.byCredential(credential.rawId);
		if (!d || d.id !== p.device) throw new ForbiddenException('That passkey is not this device’s.');
		const { signCount } = this.checked(() =>
			verifyAssertion(credential, p.challenge, this.rp, {
				publicKey: d.publicKey as string,
				alg: d.alg as number,
				signCount: d.signCount,
			}),
		);
		this.devices.counted(d.id, signCount);
		this.lock.bind(session, d.id);
		return this.lock.grantCheck(session);
	}
}
