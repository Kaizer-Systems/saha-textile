import { ConflictException, GoneException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
	type AccountCode,
	type AccountCodeView,
	type AccountDetails,
	type AccountInvite,
	type AccountRow,
	type AddAccount,
	type Me,
	type SaveProfile,
	type UnlockAnswer,
} from '@saha-textile/release-console-contracts';

import { AccountCodes, type CodeRow } from './account-codes.js';
import { type Account, AccountsStore, meOf, personOf, whoOf } from './accounts-store.js';
import { photoOf } from './photo.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { PushService } from '../push/push.service.js';
import { PublicAddress, consoleOrigin } from '../server-mode/public-address.js';
import { ConsoleStore, newId } from '../store/console-store.js';

/**
 * Accounts (brief "Console Sign-in and Access", 25 Dec 2026): Console settings › Accounts, each person's own Profile,
 * and the page a joining code opens. Everyone here may do everything; each change asks for the PIN of the person asking.
 */
@Injectable()
export class AccountsService {
	constructor(
		private readonly accounts: AccountsStore,
		private readonly codes: AccountCodes,
		private readonly lock: LockService,
		private readonly devices: DevicesStore,
		private readonly push: PushService,
		private readonly address: PublicAddress,
		private readonly store: ConsoleStore,
	) {}

	private me(session: string | undefined): Account {
		const a = this.lock.accountOf(session);
		if (!a) throw new UnauthorizedException('The console is locked.');
		return a;
	}

	private other(id: string): Account {
		const a = this.accounts.get(id);
		if (!a) throw new NotFoundException('This account is no longer here.');
		return a;
	}

	/** "PIN", "Password", then each way the person's devices sign in ("Touch ID" of "Touch ID · passkey"), once each. */
	private waysOf(a: Account): string[] {
		const passkeys = this.devices.of(a.id).filter((d) => d.credentialId !== null);
		return [
			...new Set([
				...(a.pin ? ['PIN'] : []),
				...(a.password ? ['Password'] : []),
				...passkeys.map((d) => d.proof.split(' · ')[0] as string),
			]),
		];
	}

	/** Everyone who can sign in: the person asking first, then the others, oldest first. */
	rows(session: string | undefined): AccountRow[] {
		const mine = this.me(session).id;
		return this.accounts
			.all()
			.map((a) => ({
				...meOf(a),
				signsInWith: this.waysOf(a),
				lastSignIn: a.lastSignIn,
				current: a.id === mine,
			}))
			.sort((a, b) => Number(b.current) - Number(a.current));
	}

	/* ----- Profile ----- */

	saveProfile(session: string | undefined, { pin, ...d }: SaveProfile): Me {
		const before = this.me(session);
		this.free(d, before.id);
		this.lock.confirm(session, pin, 'change your details');
		return this.store.step(() => {
			this.accounts.rename(before.id, d);
			const after = this.me(session);
			this.store.audit(
				null,
				'account-changed',
				`${before.name} (${before.login}, ${before.email}) is now ${after.name} (${after.login}, ${after.email})`,
				whoOf(after),
			);
			return meOf(after);
		});
	}

	savePhoto(session: string | undefined, image: string): Me {
		return this.picture(session, photoOf(image), 'A new photo');
	}

	defaultPhoto(session: string | undefined): Me {
		return this.picture(session, null, 'The default picture');
	}

	private picture(session: string | undefined, image: Buffer | null, words: string): Me {
		const { id } = this.me(session);
		return this.store.step(() => {
			this.accounts.setPhoto(id, image);
			this.store.audit(null, 'photo-changed', words);
			return meOf(this.me(session));
		});
	}

	photo(id: string, version: string): Buffer {
		const image = this.accounts.photo(id, version);
		if (!image) throw new NotFoundException('No such photo.');
		return image;
	}

	/* ----- Console settings › Accounts ----- */

	private free(d: AccountDetails, self: string | null = null): void {
		const why = this.accounts.taken(d, self);
		if (why) throw new ConflictException(why);
	}

	private code(kind: AccountCode['kind'], account: string, d: AccountDetails, by: string, origin: string | null) {
		return this.codes.make(kind, account, d, by, this.address.url() ?? origin ?? consoleOrigin());
	}

	/** Someone new: a joining code. The account itself is made when they choose their PIN. */
	add(session: string | undefined, { pin, ...d }: AddAccount, origin: string | null): AccountCode {
		this.free(d);
		const by = this.lock.confirm(session, pin, `add an account for ${d.name}`);
		return this.store.step(() => {
			this.store.audit(null, 'account-code', `A joining code for ${d.name} (${d.login})`);
			return this.code('join', newId(), d, by.name, origin);
		});
	}

	/** A forgotten PIN: a code for the person to choose a new one. Until they use it, their old PIN still works. */
	reset(session: string | undefined, id: string, pin: string, origin: string | null): AccountCode {
		const a = this.other(id);
		const by = this.lock.confirm(session, pin, `reset the PIN of ${a.name}`);
		return this.store.step(() => {
			this.store.audit(null, 'account-code', `A code for ${a.name} (${a.login}) to choose a new PIN`);
			return this.code('reset', a.id, a, by.name, origin);
		});
	}

	/** Removes someone else's account: their sessions, devices and picture end at once; the audit keeps their name. */
	remove(session: string | undefined, id: string, pin: string): void {
		const a = this.other(id);
		if (a.id === this.me(session).id)
			throw new ConflictException('You cannot remove your own account. Another account can.');
		this.lock.confirm(session, pin, `remove the account of ${a.name}`);
		this.store.step(() => {
			this.accounts.remove(a.id);
			this.codes.endOf(a.id);
			for (const d of this.devices.of(a.id)) {
				this.devices.remove(d.id);
				this.push.forget(d.id);
			}
			this.store.audit(
				null,
				'account-removed',
				`${a.name} (${a.login}) · their sessions, devices and picture ended`,
			);
		});
		this.lock.endAccount(a.id);
	}

	codeView(id: string): AccountCodeView {
		return this.codes.view(id);
	}

	endCode(id: string): void {
		this.codes.end(id);
	}

	/* ----- the page a joining code opens ----- */

	private opened(token: string): CodeRow {
		const c = this.codes.byToken(token);
		if (!c || (c.kind === 'reset' && !this.accounts.get(c.account)))
			throw new GoneException('This code has been used or has ended. Ask for a new one.');
		return c;
	}

	invite(token: string): AccountInvite {
		const c = this.opened(token);
		this.codes.opened(c.id);
		const a = this.accounts.get(c.account);
		return {
			person: a ? personOf(a) : { id: c.account, name: c.name, photo: null },
			login: a?.login ?? c.login,
			kind: c.kind,
			expiresAt: new Date(c.until).toISOString(),
		};
	}

	/** The person chooses their PIN: a new account is made now, a known one gets it, and they are signed in. */
	join(token: string, pin: string): UnlockAnswer {
		const c = this.opened(token);
		if (c.kind === 'join') this.free(c);
		// A code used up without its account or its PIN would leave the person outside with nothing to try again with.
		return this.store.step(() => {
			this.codes.use(c.id);
			if (c.kind === 'join')
				this.accounts.insert({ name: c.name, email: c.email, login: c.login }, null, c.account);
			const a = this.accounts.get(c.account) as Account;
			const by = c.askedBy ? ` with a code from ${c.askedBy}` : ' with a code made on the console’s own computer';
			this.store.audit(
				null,
				c.kind === 'join' ? 'account-added' : 'pin-reset',
				c.kind === 'join' ? `${a.name} (${a.login}) joined${by}` : `A new PIN was chosen${by}`,
				whoOf(a),
			);
			return { session: this.lock.joined(c.account, pin), account: a.id, named: a.name !== '' };
		});
	}
}
