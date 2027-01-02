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
	type PasskeyRegistration,
	type PasskeySignInAnswer,
	type PhonePasskey,
	type RequestTicket,
	type SignInHint,
} from '@saha-textile/release-console-contracts';

import { type DeviceRow, DevicesStore } from './devices-store.js';
import {
	type NewPasskey,
	PASSKEY_ALGORITHMS,
	PasskeyError,
	type RelyingParty,
	partyFor,
	verifyAssertion,
	verifyRegistration,
} from './webauthn.js';
import { type Account, AccountsStore, whoOf } from '../accounts/accounts-store.js';
import { LockService } from '../lock/lock.service.js';
import { pushedList } from '../push/push-kinds.js';
import { PushService } from '../push/push.service.js';
import { PublicAddress, consoleOrigin } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

/** A passkey request is answered within 2 minutes, once. */
export const CEREMONY_SECONDS = 120;
/** At most this many requests wait at a time; the oldest goes first. */
export const MAX_PENDING = 64;

type Purpose = 'add' | 'sign-in' | 'check' | 'phone';
/** Phones and tablets: a device whose passkey a computer may use over the browser's QR code (devices brief 2 · C). */
const PHONES: ReadonlySet<string> = new Set(['iphone', 'ipad', 'android']);
interface Pending {
	purpose: Purpose;
	challenge: string;
	/** The session that asked (adding and checking); null for signing in. */
	session: string | null;
	/** The device whose passkey is asked for (a check, or a sign-in on a known device). */
	device: string | null;
	/** The page address the request was made for: the answer must come from there, signed for its host. */
	origin: string;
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
 * approves each change with its face, finger or screen lock. A device with nothing better uses its person's PIN. Each
 * device is one person's: its passkey signs that person in and approves that person's changes only. Removing a device
 * ends its passkey, its sessions and its push at once.
 */
@Injectable()
export class DevicesService {
	private readonly pending = new Map<string, Pending>();

	constructor(
		private readonly devices: DevicesStore,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly push: PushService,
		private readonly address: PublicAddress,
		private readonly accounts: AccountsStore,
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
				pushed: pushedList(),
			},
		};
	}

	/**
	 * The relying party for a page address: the console's own page and its public address are both allowed (the Mac
	 * behind the tunnel is opened at both); anything else, or none named, is the console's own page.
	 */
	private party(origin: string | null): RelyingParty {
		const allowed = this.address.origins();
		return partyFor(origin !== null && allowed.includes(origin) ? origin : (allowed[0] as string));
	}

	/** The address a device's passkey belongs to: kept since it was made, else the console's own page's host. */
	private static rpOf(d: DeviceRow): string {
		return d.rpId ?? new URL(consoleOrigin()).hostname;
	}

	/** A device whose passkey works at this relying party (a passkey made elsewhere never offers itself here). */
	private static usable(d: DeviceRow | null, rp: RelyingParty): d is DeviceRow {
		return !!d?.credentialId && DevicesService.rpOf(d) === rp.rpId;
	}

	/** What the lock screen offers a device it knows by id: its passkey here, and when it last signed in. */
	hint(id: string, origin: string | null = null): SignInHint {
		const d = this.devices.get(id);
		return {
			passkey: DevicesService.usable(d, this.party(origin)),
			name: d?.name ?? null,
			proof: d?.proof ?? null,
			platform: d?.platform ?? null,
			lastSignIn: d?.lastSignIn ?? null,
			account: d?.account ?? null,
		};
	}

	/** Whose session this is; every route that asks runs behind the session guard, so it is somebody's. */
	private person(session: string): Account {
		const a = this.lock.accountOf(session);
		if (!a) throw new UnauthorizedException('The console is locked.');
		return a;
	}

	private issue(
		purpose: Purpose,
		session: string | null,
		device: string | null,
		rp: RelyingParty,
	): { ticket: string; challenge: string } {
		const now = Date.now();
		for (const [k, p] of this.pending) if (p.until < now) this.pending.delete(k);
		while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);
		const ticket = randomBytes(24).toString('base64url');
		const challenge = randomBytes(32).toString('base64url');
		const origin = rp.origins[0] as string;
		this.pending.set(ticket, { purpose, challenge, session, device, origin, until: now + CEREMONY_SECONDS * 1000 });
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
	 * one already listed. It is named after the person signed in, or the one a join is for (`login`).
	 */
	addOptions(
		session: string,
		name: string,
		origin: string | null = null,
		login = this.person(session).login,
	): CreationTicket {
		const rp = this.party(origin);
		const { ticket, challenge } = this.issue('add', session, null, rp);
		return {
			ticket,
			options: {
				challenge,
				rp: { id: rp.rpId, name: 'Release Console' },
				user: {
					id: randomBytes(16).toString('base64url'),
					name: `${login} · ${name}`,
					displayName: `Release Console · ${login} · ${name}`,
				},
				pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
				timeout: CEREMONY_SECONDS * 1000,
				excludeCredentials: [],
				authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
				attestation: 'none',
			},
		};
	}

	/**
	 * Adds this device: with its new passkey, or with none (it uses the PIN). Confirmed with the device check. Pressed
	 * twice it is listed once: a passkey request works once, and a browser without a passkey is the device it just added.
	 */
	add(session: string, input: AddDevice): Device {
		let passkey: NewPasskey | null = null;
		let rpId: string | null = null;
		if (input.passkey) {
			const { credential, ticket } = input.passkey;
			const p = this.take(ticket, 'add', session);
			const rp = partyFor(p.origin);
			passkey = this.checked(() => verifyRegistration(credential, p.challenge, rp));
			rpId = rp.rpId;
			if (this.devices.byCredential(passkey.credentialId))
				throw new ConflictException('This passkey is listed already.');
		}
		const { id: account } = this.lock.confirm(session, input.pin, 'add a device');
		const mine = this.devices.get(this.lock.deviceOf(session) ?? '');
		if (!passkey && mine?.credentialId === null && mine.name === input.name && mine.platform === input.platform)
			return DevicesStore.view(mine, mine.id);
		const now = new Date().toISOString();
		const row = this.store.step(() => {
			this.store.audit(null, 'device-added', `${input.name} · ${input.proof}`);
			return this.devices.insert({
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
				rpId,
				account,
			});
		});
		// A passkey made here proves this browser is the device; one added with the PIN only says so (review R5 F12).
		this.lock.bind(session, row.id, passkey !== null);
		void this.push.deviceAdded(row);
		return DevicesStore.view(row, row.id);
	}

	/**
	 * A new passkey made for a join (Add another device, devices brief 2 · A): checked like any added device's, at the
	 * page address it was asked from, and never listed already. Nothing is saved until the device that asked approves.
	 */
	joinPasskey(join: string, ticket: string, credential: PasskeyRegistration): { passkey: NewPasskey; rpId: string } {
		const p = this.take(ticket, 'add', join);
		const rp = partyFor(p.origin);
		const passkey = this.checked(() => verifyRegistration(credential, p.challenge, rp));
		if (this.devices.byCredential(passkey.credentialId))
			throw new ConflictException('This passkey is listed already.');
		return { passkey, rpId: rp.rpId };
	}

	/** The person's own phones (and tablets) whose passkey works at this page address. */
	private phones(session: string, origin: string | null): DeviceRow[] {
		const rp = this.party(origin);
		return this.devices
			.of(this.person(session).id)
			.filter((d) => PHONES.has(d.platform) && DevicesService.usable(d, rp));
	}

	/** Whether the person has a phone with a passkey here: a device without its own offers it under the PIN boxes. */
	phonePasskey(session: string, origin: string | null = null): PhonePasskey {
		const phone = this.phones(session, origin)[0];
		return { available: !!phone, name: phone?.name ?? null };
	}

	/**
	 * A device check with a phone's passkey over the browser's own QR code (WebAuthn's "hybrid" way): offered to a
	 * device without a passkey of its own, such as a Linux desktop.
	 */
	phoneCheckOptions(session: string, origin: string | null = null): RequestTicket {
		const rp = this.party(origin);
		const phones = this.phones(session, origin);
		if (!phones.length) throw new NotFoundException('No phone with a passkey here. Use your PIN.');
		const { ticket, challenge } = this.issue('phone', session, null, rp);
		return {
			ticket,
			options: {
				challenge,
				rpId: rp.rpId,
				timeout: CEREMONY_SECONDS * 1000,
				userVerification: 'required',
				allowCredentials: phones.map((d) => ({
					type: 'public-key' as const,
					id: d.credentialId as string,
					transports: ['hybrid'],
				})),
			},
		};
	}

	/** The phone's answer, swapped for the one-time code this session's change sends as its PIN. */
	phoneCheck(session: string, ticket: string, credential: PasskeyAssertion): string {
		const p = this.take(ticket, 'phone', session);
		const rp = partyFor(p.origin);
		const d = this.devices.byCredential(credential.rawId);
		if (!d || !this.phones(session, p.origin).some((own) => own.id === d.id))
			throw new ForbiddenException('That passkey is not one of your listed phones’.');
		const { signCount } = this.checked(() =>
			verifyAssertion(credential, p.challenge, rp, {
				publicKey: d.publicKey as string,
				alg: d.alg as number,
				signCount: d.signCount,
			}),
		);
		this.store.step(() => {
			this.devices.counted(d.id, signCount);
			this.devices.touch(d.id, 'approved a change on another device');
		});
		return this.lock.grantCheck(session);
	}

	/** Removes a device: its passkey, its sessions and its push end at once. */
	remove(session: string, id: string, pin: string): void {
		const d = this.devices.get(id);
		if (!d) throw new NotFoundException('No such device.');
		this.lock.confirm(session, pin, `remove the device ${d.name}`);
		this.store.step(() => {
			this.devices.remove(id);
			this.push.forget(id);
			this.store.audit(null, 'device-removed', `${d.name} · its passkey, sessions and push ended`);
		});
		this.lock.endDevice(id);
	}

	/**
	 * A device that signed in with the PIN says which it is: its session is tied to it and it shows as used. Said, not
	 * proven (review R5 F12): it takes the device check and is audited. A cloud change from this session still reaches
	 * that device's push, since only a passkey proves a device, so the claim changes nothing about who is told.
	 */
	seen(session: string, id: string, pin: string): void {
		const d = this.devices.get(id);
		if (!d || d.account !== this.person(session).id) throw new NotFoundException('No such device of yours.');
		this.lock.confirm(session, pin, `say this browser is ${d.name}`);
		this.store.step(() => {
			this.devices.touch(id, null);
			this.store.audit(
				null,
				'device-seen',
				`A browser signed in with the PIN says it is ${d.name} (not proven by its passkey)`,
			);
		});
		this.lock.bind(session, id);
	}

	/**
	 * The lock screen's passkey: this device's own when it is known and made at this address, else any of the
	 * console's made here (or a phone's).
	 */
	signInOptions(device: string | null, origin: string | null = null): RequestTicket {
		const rp = this.party(origin);
		const d = device ? this.devices.get(device) : null;
		const own = DevicesService.usable(d, rp) ? d : null;
		const { ticket, challenge } = this.issue('sign-in', null, own?.id ?? null, rp);
		return {
			ticket,
			options: {
				challenge,
				rpId: rp.rpId,
				timeout: CEREMONY_SECONDS * 1000,
				userVerification: 'required',
				allowCredentials: own ? [descriptor(own)] : [],
			},
		};
	}

	/** Signs in with a listed passkey: a session of 12 hours, tied to its device. */
	signIn(ticket: string, credential: PasskeyAssertion): PasskeySignInAnswer {
		const p = this.take(ticket, 'sign-in', null);
		const rp = partyFor(p.origin);
		const d = this.devices.byCredential(credential.rawId);
		const person = d && this.accounts.get(d.account);
		if (!person || !d.publicKey || !DevicesService.usable(d, rp) || (p.device && p.device !== d.id))
			throw new UnauthorizedException('This passkey is not listed in Devices and alerts.');
		if (this.lock.lockedUntil(person)) throw new ForbiddenException('Locked after too many wrong tries.');
		let signCount: number;
		try {
			signCount = verifyAssertion(credential, p.challenge, rp, {
				publicKey: d.publicKey,
				alg: d.alg as number,
				signCount: d.signCount,
			}).signCount;
		} catch (err) {
			this.store.audit(null, 'unlock-failed', `A passkey sign-in on ${d.name} was refused`, whoOf(person));
			throw new UnauthorizedException((err as Error).message);
		}
		const session = this.store.step(() => {
			this.devices.signedIn(d.id, signCount);
			this.store.audit(null, 'unlock', `Signed in with the passkey of ${d.name}`, whoOf(person));
			return this.lock.open('passkey', d.id, person.id);
		});
		return { session, account: person.id, device: d.id, named: person.name !== '' };
	}

	/** A device check for one change: this device's passkey, asked for by this session. */
	checkOptions(session: string, device: string, origin: string | null = null): RequestTicket {
		const rp = this.party(origin);
		const d = this.devices.get(device);
		if (!d?.credentialId || d.account !== this.person(session).id)
			throw new NotFoundException('This device has no passkey of yours. Use your PIN.');
		if (!DevicesService.usable(d, rp))
			throw new NotFoundException('This device’s passkey belongs to the console’s other address. Use your PIN.');
		const { ticket, challenge } = this.issue('check', session, d.id, rp);
		return {
			ticket,
			options: {
				challenge,
				rpId: rp.rpId,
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
			verifyAssertion(credential, p.challenge, partyFor(p.origin), {
				publicKey: d.publicKey as string,
				alg: d.alg as number,
				signCount: d.signCount,
			}),
		);
		this.devices.counted(d.id, signCount);
		// Its own passkey answered on this session: the browser is that device (review R5 F12).
		this.lock.bind(session, d.id, true);
		return this.lock.grantCheck(session);
	}
}
