import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	Mailbox,
	MailboxFilter,
	MailboxFilterWrite,
	MailboxSettings,
	MailboxSignature,
	MailboxSignatureWrite,
	MailboxVacation,
	MailboxVacationWrite,
} from '@saha-textile/contracts';
import {
	type MailboxAccessRepository,
	type MailboxCredentials,
	type MailboxPort,
	type MailboxRepository,
	type MailboxTokenStore,
	type TransactionContext,
	mailboxRights,
} from '@saha-textile/core-domain';
import { istDay, lastDayOf } from '@saha-textile/core-domain/days';

import { refuseOlderCopy } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { MAILBOX_ACCESS_REPOSITORY, MAILBOX_PORT, MAILBOX_REPOSITORY, MAILBOX_TOKEN_STORE } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { MailboxBookkeeping, needsReconnect, rightMissing } from './mailbox-support';

/** The audit action for every Gmail settings change made here. */
export const SETTINGS_CHANGED = 'mailbox.settings_changed';

/** A signature with pictures is changed in Gmail: the compose box's cleaning would drop them. */
const HAS_PICTURES = /<img\b/i;

/** An automatic reply's first and last day in India. Gmail keeps the moment it stops, after the whole of the last one. */
const replyDays = ({ startTime, endTime }: Pick<MailboxVacation, 'startTime' | 'endTime'>) => ({
	from: startTime && istDay(startTime),
	to: endTime && lastDayOf(endTime),
});

/** An automatic reply as one value, to compare the one a form read with the one Gmail has now. */
const replyAsOne = (reply: MailboxVacation): string => {
	const { enabled, subject, message, contactsOnly, domainOnly, startTime, endTime } = reply;
	return JSON.stringify([enabled, subject, message, contactsOnly, domainOnly, startTime, endTime]);
};

interface Opened {
	mailbox: Mailbox;
	credentials: MailboxCredentials;
}

/**
 * A mailbox's Gmail settings (G1), for people with its Settings right: filters (list, add, delete;
 * Gmail cannot edit one, so a change adds the new filter and then deletes the old), the vacation
 * reply, and the main address's signature. Forwarding filters are shown and never made here:
 * forwarding stays in Gmail and Workspace (owner's request, 19 Nov).
 */
@Injectable()
export class MailboxSettingsService {
	constructor(
		@Inject(MAILBOX_PORT) private readonly gmail: MailboxPort,
		@Inject(MAILBOX_REPOSITORY) private readonly mailboxes: MailboxRepository,
		@Inject(MAILBOX_ACCESS_REPOSITORY) private readonly access: MailboxAccessRepository,
		@Inject(MAILBOX_TOKEN_STORE) private readonly tokens: MailboxTokenStore,
		private readonly books: MailboxBookkeeping,
		/** Not optional where the app wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange'> | null = null,
	) {}

	async read(adminUserId: string, mailboxId: string): Promise<MailboxSettings> {
		const { mailbox, credentials } = await this.open(adminUserId, mailboxId);
		const [filters, vacation, sendAs] = await this.books.guard(mailbox, () =>
			Promise.all([
				this.gmail.listFilters(credentials),
				this.gmail.getVacation(credentials),
				this.gmail.listSendAs(credentials),
			]),
		);
		const main = sendAs.find((entry) => entry.isPrimary) ?? sendAs[0];
		const html = main?.signature ?? '';
		const signature: MailboxSignature = {
			address: main?.address ?? mailbox.address,
			html,
			editable: !HAS_PICTURES.test(html),
		};
		return { filters, vacation, signature };
	}

	/**
	 * Adds a filter. With `replaces` it is a change: the new filter goes in first and the old one is
	 * deleted only after, so a refused change leaves the old filter working.
	 */
	async addFilter(adminUserId: string, mailboxId: string, write: MailboxFilterWrite): Promise<MailboxFilter> {
		const { mailbox, credentials } = await this.open(adminUserId, mailboxId);
		if (write.replaces) {
			const current = await this.books.guard(mailbox, () => this.gmail.listFilters(credentials));
			const old = current.find((filter) => filter.id === write.replaces);
			if (!old) throw new NotFoundException(accountsRefusal('filter_gone'));
			if (old.forwardTo) throw new ForbiddenException(accountsRefusal('forwarding_filter'));
		}
		const created = await this.books.guard(mailbox, () => this.gmail.createFilter(credentials, write));
		if (write.replaces) {
			const replaced = write.replaces;
			await this.books.guard(mailbox, () => this.gmail.deleteFilter(credentials, replaced));
		}
		await this.audit(adminUserId, mailboxId, write.replaces ? 'filter_changed' : 'filter_added', {
			filterId: created.id,
			...(write.replaces ? { replaced: write.replaces } : {}),
		});
		return created;
	}

	async deleteFilter(adminUserId: string, mailboxId: string, filterId: string): Promise<void> {
		const { mailbox, credentials } = await this.open(adminUserId, mailboxId);
		const current = await this.books.guard(mailbox, () => this.gmail.listFilters(credentials));
		const filter = current.find((entry) => entry.id === filterId);
		if (!filter) throw new NotFoundException(accountsRefusal('filter_gone'));
		if (filter.forwardTo) throw new ForbiddenException(accountsRefusal('forwarding_filter'));
		await this.books.guard(mailbox, () => this.gmail.deleteFilter(credentials, filterId));
		await this.audit(adminUserId, mailboxId, 'filter_deleted', { filterId });
	}

	/**
	 * Saves the automatic reply, unless it has changed since the form read it, here or in Gmail. Gmail takes no condition
	 * with a change, so of two saves in the same second, before the first has reached Gmail, the later one still stands.
	 *
	 * Its days are judged while it is on: those it is on with already may stay, so an end that has passed since is refused
	 * only when the reply is switched on again.
	 */
	async saveVacation(adminUserId: string, mailboxId: string, write: MailboxVacationWrite): Promise<MailboxVacation> {
		const { mailbox, credentials } = await this.open(adminUserId, mailboxId);
		const { asRead, ...reply } = write;
		const current = await this.books.guard(mailbox, () => this.gmail.getVacation(credentials));
		refuseOlderCopy(replyAsOne(asRead), replyAsOne(current));
		if (reply.enabled) {
			await this.dates?.checkRange({ from: 'vacation.startTime', to: 'vacation.endTime' }, replyDays(reply), {
				person: null,
				saved: current.enabled ? replyDays(current) : undefined,
				paths: { from: 'startTime', to: 'endTime' },
			});
		}
		const saved = await this.books.guard(mailbox, () => this.gmail.updateVacation(credentials, reply));
		await this.audit(adminUserId, mailboxId, 'vacation', { enabled: saved.enabled });
		return saved;
	}

	/**
	 * The main address's signature, unless it has changed since the form read it (as for the automatic reply). Gmail keeps
	 * it; the mailbox's own list of addresses is read from Gmail again after it, so the compose box shows the new one
	 * straight away. After a stop in between, the next **Refresh aliases** or save of the signature brings it.
	 */
	async saveSignature(
		adminUserId: string,
		mailboxId: string,
		{ html, asRead }: MailboxSignatureWrite,
	): Promise<MailboxSignature> {
		const { mailbox, credentials } = await this.open(adminUserId, mailboxId);
		const sendAs = await this.books.guard(mailbox, () => this.gmail.listSendAs(credentials));
		const main = sendAs.find((entry) => entry.isPrimary) ?? sendAs[0];
		if (!main) throw new NotFoundException(accountsRefusal('mailbox_address_not_found'));
		if (HAS_PICTURES.test(main.signature)) throw new ConflictException(accountsRefusal('signature_has_pictures'));
		refuseOlderCopy(asRead, main.signature);
		await this.books.guard(mailbox, () => this.gmail.updateSignature(credentials, main.address, html));
		const fresh = await this.books.guard(mailbox, () => this.gmail.listSendAs(credentials));
		await this.books.inOneStep(async (context) => {
			await this.mailboxes.change(mailbox, { sendAs: fresh });
			await this.audit(adminUserId, mailboxId, 'signature', { address: main.address }, context);
		});
		const now = fresh.find((entry) => entry.address === main.address);
		return { address: main.address, html: now?.signature ?? '', editable: true };
	}

	/** The Settings right in this mailbox, and Google's permission for settings. */
	private async open(adminUserId: string, mailboxId: string): Promise<Opened> {
		const rights = mailboxRights(await this.access.listForAdminUser(adminUserId), adminUserId, mailboxId);
		if (!rights.size) throw new NotFoundException(accountsRefusal('mailbox_not_found'));
		if (!rights.has('settings')) throw rightMissing('settings');
		const mailbox = await this.mailboxes.findById(mailboxId);
		if (!mailbox) throw new NotFoundException(accountsRefusal('mailbox_not_found'));
		if (mailbox.status !== 'connected') throw needsReconnect(mailbox.address);
		if (this.gmail.featuresMissing(mailbox.grantedScopes).includes('settings')) {
			throw new ConflictException(accountsRefusal('mailbox_reconnect_for_settings'));
		}
		const refreshToken = await this.tokens.get(mailbox.id);
		if (!refreshToken) {
			await this.mailboxes.change(mailbox, { status: 'needs_reconnect' });
			throw needsReconnect(mailbox.address);
		}
		return { mailbox, credentials: { address: mailbox.address, refreshToken } };
	}

	private audit(
		adminUserId: string,
		mailboxId: string,
		what: string,
		details: Record<string, unknown>,
		context?: TransactionContext,
	) {
		return this.books.record(adminUserId, SETTINGS_CHANGED, mailboxId, { what, ...details }, context);
	}
}
