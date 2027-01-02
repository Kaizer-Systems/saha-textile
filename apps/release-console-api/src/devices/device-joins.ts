import { randomBytes, randomInt } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	GoneException,
	Injectable,
	NotFoundException,
	UnauthorizedException,
} from '@nestjs/common';
import {
	type CreationTicket,
	type DevicePlatform,
	type JoinMade,
	type JoinPublic,
	type JoinStarted,
	type JoinState,
	type JoinView,
} from '@saha-textile/release-console-contracts';

import { DevicesStore } from './devices-store.js';
import { DevicesService } from './devices.service.js';
import { type Account, AccountsStore } from '../accounts/accounts-store.js';
import { LockService } from '../lock/lock.service.js';
import { PushService } from '../push/push.service.js';
import { PublicAddress, consoleOrigin } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

import type { NewPasskey } from './webauthn.js';

/** A join works once, for 5 minutes (devices brief 2 · A). */
export const JOIN_MINUTES = 5;
/** Wrong codes typed before every open join ends (a code has 32^6 values; this keeps guessing hopeless). */
export const MAX_WRONG_CODES = 10;
/** The code's letters: no 0/O, 1/I/L, so it is read aloud and typed without doubt. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface Join {
	id: string;
	token: string;
	code: string;
	/** The session that asked, and its device's name. */
	by: string;
	/** Whose device it will be: the person who asked. */
	account: string;
	/** Null when the asking session's device is not listed (signed in with the PIN only). */
	byName: string | null;
	until: number;
	openedAt: string | null;
	madeAt: string | null;
	made: {
		name: string;
		proof: string;
		platform: DevicePlatform;
		passkey: NewPasskey | null;
		rpId: string | null;
		/** A device without a passkey: the session its PIN opened, handed over once approved. */
		pinSession: string | null;
	} | null;
	state: Exclude<JoinState, 'expired'>;
	result: { session: string; device: string } | null;
}

export const codeOf = () => {
	const pick = () => Array.from({ length: 3 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
	return `${pick()}-${pick()}`;
};
/** The asking device as the activity log names it. */
const asker = (j: Join) => j.byName ?? 'a signed-in device';

/** A typed code, as the console keeps it: capitals, with its dash, whatever was typed between. */
export const tidyCode = (typed: string): string => {
	const raw = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
	return raw.length === 6 ? `${raw.slice(0, 3)}-${raw.slice(3)}` : raw;
};

/**
 * Adding another device by QR code (devices brief 2 · A, owner Q1 A, D4): a device already signed in asks for a join;
 * its QR code holds a one-time link to the console's public address (`/join?t=…`), and the short code is for a device
 * without a camera. The new device opens it (behind Cloudflare Access, so it passes Cloudflare's own sign-in first), makes
 * its own passkey at that address, and the device that asked approves it with its own device check, the codes on both
 * screens matching. Approving lists it, signs it in, and tells every other device (a critical push). One use, 5 min.
 */
@Injectable()
export class DeviceJoins {
	private readonly joins = new Map<string, Join>();
	private wrongCodes = 0;
	/** Told when ten wrong codes end every open join: the accounts' codes end with them (account-codes.ts). */
	private readonly tooMany: (() => void)[] = [];
	now: () => number = Date.now;

	constructor(
		private readonly devices: DevicesStore,
		private readonly service: DevicesService,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly push: PushService,
		private readonly address: PublicAddress,
		private readonly accounts: AccountsStore,
	) {}

	onTooManyWrong(tell: () => void): void {
		this.tooMany.push(tell);
	}

	private prune(): void {
		for (const [id, j] of this.joins) if (j.until + 60_000 < this.now()) this.joins.delete(id);
	}

	private stateOf(j: Join): JoinState {
		return j.state !== 'approved' && j.state !== 'refused' && j.until < this.now() ? 'expired' : j.state;
	}

	/** Starts a join from a signed-in session: the link for its QR code (the public address when known), and the code. */
	start(session: string, origin: string | null): JoinStarted {
		this.prune();
		const asking = this.lock.accountOf(session);
		if (!asking) throw new UnauthorizedException('The console is locked.');
		const id = randomBytes(16).toString('base64url');
		const token = randomBytes(32).toString('base64url');
		const device = this.lock.deviceOf(session);
		const byName = (device && this.devices.get(device)?.name) || null;
		const join: Join = {
			id,
			token,
			code: codeOf(),
			by: session,
			account: asking.id,
			byName,
			until: this.now() + JOIN_MINUTES * 60_000,
			openedAt: null,
			madeAt: null,
			made: null,
			state: 'waiting',
			result: null,
		};
		this.joins.set(id, join);
		const base = this.address.url() ?? origin ?? consoleOrigin();
		return {
			id,
			code: join.code,
			url: `${base}/join?t=${token}`,
			expiresAt: new Date(join.until).toISOString(),
		};
	}

	/** The join the session asked for. */
	private own(session: string, id: string): Join {
		const j = this.joins.get(id);
		if (!j || j.by !== session) throw new NotFoundException('No such request to add a device.');
		return j;
	}

	/** What the device that asked sees. */
	view(session: string, id: string): JoinView {
		const j = this.own(session, id);
		return {
			id: j.id,
			code: j.code,
			state: this.stateOf(j),
			expiresAt: new Date(j.until).toISOString(),
			openedAt: j.openedAt,
			madeAt: j.madeAt,
			device: j.made ? { name: j.made.name, proof: j.made.proof, platform: j.made.platform } : null,
		};
	}

	private byToken(token: string): Join {
		this.prune();
		const j = [...this.joins.values()].find((x) => x.token === token);
		if (!j) throw new NotFoundException('This link has been used or has ended. Ask for a new code.');
		return j;
	}

	private open(token: string): Join {
		const j = this.byToken(token);
		if (this.stateOf(j) === 'expired') throw new GoneException('This link has ended. Ask for a new code.');
		return j;
	}

	/** What the new device sees; once approved, its session and id, handed over once. */
	visit(token: string): JoinPublic {
		const j = this.byToken(token);
		const state = this.stateOf(j);
		if (state === 'waiting') {
			j.openedAt = new Date(this.now()).toISOString();
			j.state = 'opened';
		}
		const result = j.result;
		if (result) this.joins.delete(j.id);
		return {
			code: j.code,
			askedBy: j.byName,
			state: this.stateOf(j),
			expiresAt: new Date(j.until).toISOString(),
			session: result?.session ?? null,
			device: result?.device ?? null,
		};
	}

	/** The code typed on a device without a camera: its link's token. Wrong codes count, and end every join at 10. */
	byCode(typed: string): { token: string } {
		this.prune();
		const code = tidyCode(typed);
		const j = [...this.joins.values()].find((x) => x.code === code && this.stateOf(x) !== 'expired');
		if (!j || j.state === 'approved' || j.state === 'refused') {
			this.wrongCodes += 1;
			if (this.wrongCodes >= MAX_WRONG_CODES) {
				this.joins.clear();
				this.wrongCodes = 0;
				for (const tell of this.tooMany) tell();
			}
			throw new NotFoundException('No request has this code. Check it on the device that asked.');
		}
		this.wrongCodes = 0;
		return { token: j.token };
	}

	/** What the new device's browser needs to make its passkey, at its own page address. */
	options(token: string, name: string, origin: string | null): CreationTicket {
		const j = this.open(token);
		if (j.made) throw new ConflictException('This device was made already; wait for the approval.');
		return this.service.addOptions(`join:${j.id}`, name, origin, this.person(j).login);
	}

	/** Whose device it will be; the join ends with an account removed meanwhile. */
	private person(j: Join): Account {
		const a = this.accounts.get(j.account);
		if (!a) throw new GoneException('This link has ended. Ask for a new code.');
		return a;
	}

	/** The new device, with its new passkey, or its person's PIN where it has none: then it waits for the approval. */
	made(token: string, body: JoinMade): JoinPublic {
		const j = this.open(token);
		if (j.made) throw new ConflictException('This device was made already; wait for the approval.');
		let passkey: NewPasskey | null = null;
		let rpId: string | null = null;
		let pinSession: string | null = null;
		if (body.passkey) {
			({ passkey, rpId } = this.service.joinPasskey(
				`join:${j.id}`,
				body.passkey.ticket,
				body.passkey.credential,
			));
		} else if (body.pin) {
			pinSession = this.lock.unlock({ account: this.person(j).id, pin: body.pin });
		} else throw new BadRequestException('Make a passkey, or give your PIN on a device without one.');
		j.made = { name: body.name, proof: body.proof, platform: body.platform, passkey, rpId, pinSession };
		j.madeAt = new Date(this.now()).toISOString();
		j.state = 'made';
		return this.visit(token);
	}

	/**
	 * Approves the new device with the asking device's own check: it is listed, signed in (a passkey session of 12 hours,
	 * or its PIN session), recorded, and every other device hears of it at once.
	 */
	approve(session: string, id: string, pin: string): JoinView {
		const j = this.own(session, id);
		const made = j.made;
		if (this.stateOf(j) !== 'made' || !made)
			throw new ConflictException('The new device has not made its passkey yet, or this request has ended.');
		const { id: account } = this.lock.confirm(session, pin, `add the device ${made.name}`);
		const now = new Date(this.now()).toISOString();
		const { row, session: newSession } = this.store.step(() => {
			const row = this.devices.insert({
				name: made.name,
				proof: made.proof,
				platform: made.platform,
				credentialId: made.passkey?.credentialId ?? null,
				publicKey: made.passkey?.publicKey ?? null,
				alg: made.passkey?.alg ?? null,
				signCount: made.passkey?.signCount ?? 0,
				transports: made.passkey?.transports ?? [],
				createdAt: now,
				lastUsedAt: now,
				rpId: made.rpId,
				account,
			});
			this.store.audit(
				null,
				'device-added',
				`${row.name} · ${row.proof} · approved by ${asker(j)} with its code`,
			);
			return { row, session: made.pinSession ?? this.lock.open('passkey', row.id, account) };
		});
		// Its new passkey, made on it, proves the device; a device joining with the PIN only says so (review R5 F12).
		if (made.pinSession) this.lock.bind(newSession, row.id, made.passkey !== null);
		j.result = { session: newSession, device: row.id };
		j.state = 'approved';
		void this.push.deviceAdded(row);
		return this.view(session, id);
	}

	/** Refuses the new device: nothing is listed, and a PIN session it opened ends. */
	refuse(session: string, id: string): JoinView {
		const j = this.own(session, id);
		if (j.state === 'approved') throw new ForbiddenException('This device is added already; remove it instead.');
		this.store.step(() => {
			this.store.audit(null, 'device-refused', `${j.made?.name ?? 'A device'} was refused by ${asker(j)}`);
			if (j.made?.pinSession) this.lock.lock(j.made.pinSession);
		});
		j.state = 'refused';
		return this.view(session, id);
	}
}
