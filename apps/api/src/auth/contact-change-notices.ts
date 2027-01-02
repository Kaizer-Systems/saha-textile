import { Inject, Injectable } from '@nestjs/common';
import { type ContactField, type Customer, messageWent, type WorklistRow } from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	CustomerRepository,
	NotificationPort,
	PendingContactChange,
	PendingContactChangeRepository,
	TransactionContext,
	WaitingMessage,
} from '@saha-textile/core-domain';

import {
	AUDIT_LOG_REPOSITORY,
	CUSTOMER_REPOSITORY,
	NOTIFICATION_PORT,
	PENDING_CONTACT_CHANGE_REPOSITORY,
} from '../infra/tokens';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import { contactChangeWarnings } from '../storefront/contact-change-warnings';

/** A changed email or mobile: the new value, and what the account held before it. */
interface ContactMove {
	field: ContactField;
	before: string | null;
	after: string;
}

/**
 * The warning that a sign-in email or mobile is changing, to the details the account held before. It is written down in
 * the step that records the change, so a server that stops right after it leaves nobody unwarned: another copy sends it.
 *
 * A row names the change and no address: the change the customer asked for is read from its own record, one staff made
 * from its line in the edit log, and so is one that was asked for and confirmed before the warning went. Nothing is sent
 * once a change that was only asked for is cancelled, started again (that one has its own row) or run out, once the
 * change was taken back, or once the account is closed.
 *
 * It is the one message that reaches somebody whose account is being taken over. So when no channel took it, it is tried
 * again, after a few tries once a day, for as long as it is of use (`WARNED_FOR_DAYS`).
 */
/** Two weeks after a change its owner has noticed it, or asked us: a warning is of no use any more. */
const WARNED_FOR_DAYS = 14;

/** As many rows on the Worklist at most; a longer list says the same thing. */
const MOST_ROWS = 50;

@Injectable()
export class ContactChangeNotices {
	constructor(
		private readonly waiting: WaitingMessages,
		@Inject(NOTIFICATION_PORT) private readonly notifications: Pick<NotificationPort, 'send'>,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findById'>,
		@Inject(PENDING_CONTACT_CHANGE_REPOSITORY)
		private readonly pending: Pick<PendingContactChangeRepository, 'findByCustomerId'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'findById'>,
	) {
		waiting.onSend('contact_change', (message) => this.warn(message), WARNED_FOR_DAYS * 24 * 60 * 60_000);
	}

	/** The warning of a change the customer asked for. A record keeps its id when it is started again, not its last moment. */
	static asked({ id, customerId, absoluteExpiresAt }: PendingContactChange): WaitingMessage {
		return {
			id: `contact_change:${id}:${absoluteExpiresAt}`,
			kind: 'contact_change',
			recordId: customerId,
			about: { endsAt: absoluteExpiresAt },
		};
	}

	/** The line of the edit log that tells of a change the customer asked for, once it is confirmed. */
	static lineOf(change: PendingContactChange): string {
		return `aud_${ContactChangeNotices.asked(change).id}`;
	}

	/** The warning of a change staff made, recorded in this line of the edit log. */
	static made(customerId: string, auditId: string): WaitingMessage {
		return {
			id: `contact_change:${auditId}`,
			kind: 'contact_change',
			recordId: customerId,
			about: { auditId },
		};
	}

	/** Writes the warning down in the step of its change. */
	keep(message: WaitingMessage, context: TransactionContext): Promise<void> {
		return this.waiting.keep(message, context);
	}

	/** Sends it now. The change stands whatever happens here; each send is kept in the outbox and goes once. */
	send(message: WaitingMessage): Promise<void> {
		return this.waiting.send(message);
	}

	/**
	 * The Worklist's rows (Access): customers whom no message told of a change that was made, for those who may change a
	 * customer. Each goes by itself: once a channel took the warning, the change was taken back, or after two weeks.
	 */
	async worklistRows(): Promise<WorklistRow[]> {
		const stuck = await this.waiting.stuckMessages('contact_change', MOST_ROWS);
		const rows = await Promise.all(
			stuck.map(async ({ message, since }): Promise<WorklistRow[]> => {
				const customer = await this.customers.findById(message.recordId);
				if (!customer || customer.status === 'deleted') return [];
				const [first, second] = (await this.movesOf(message, customer)) ?? [];
				if (!first) return [];
				return [
					{
						id: `customer_not_warned:${message.id}`,
						kind: 'customer_not_warned',
						needs: 'check',
						area: 'access',
						params: {
							name: customer.displayName ?? customer.email ?? customer.phone ?? '',
							what: second ? 'both' : first.field,
							days: WARNED_FOR_DAYS,
						},
						askedBy: null,
						since,
						open: { path: ['/customer/edit', customer.id], query: {} },
						answerable: false,
					},
				];
			}),
		);
		return rows.flat();
	}

	private async warn(message: WaitingMessage): Promise<WaitingMessageOutcome> {
		const { id, recordId, about } = message;
		const customer = await this.customers.findById(recordId);
		if (!customer || customer.status === 'deleted') return 'done';
		const made = await this.movesOf(message, customer);
		const moves = made ?? (await this.stillAsked(customer, about['endsAt'] as string));
		// The account as it was: both details may have moved in one change.
		const before = { id: customer.id, email: customer.email, phone: customer.phone };
		for (const move of moves) before[move.field] = move.before;
		const messages = moves.flatMap(({ field, after }) =>
			contactChangeWarnings(before, field, after).map((message) => ({
				...message,
				idempotencyKey: `${id}:${field}:${message.channel}`,
			})),
		);
		const results = await Promise.all(messages.map((one) => this.notifications.send(one)));
		const went = results.map(({ status }) => messageWent(status));
		if (went.includes('waiting')) return 'held';
		// One channel is enough. Held back on purpose, it is done as well.
		if (went.includes('failed') && !went.includes('sent'))
			throw new Error('Nobody took the warning of a changed contact');
		return 'done';
	}

	private async stillAsked(customer: Customer, endsAt: string): Promise<ContactMove[]> {
		const record = await this.pending.findByCustomerId(customer.id);
		if (record?.absoluteExpiresAt !== endsAt || Date.parse(record.expiresAt) <= Date.now()) return [];
		return [{ field: record.field, before: customer[record.field], after: record.newValue }];
	}

	/**
	 * What the edit log says was changed, without what was taken back since; null while a change is only asked for. Staff's
	 * change is recorded in the step that wrote the message down, a customer's own in the step that confirms it.
	 */
	private async movesOf({ id, about }: WaitingMessage, customer: Customer): Promise<ContactMove[] | null> {
		const line = await this.audit.findById(about['auditId'] ?? `aud_${id}`);
		if (!line) return about['auditId'] ? [] : null;
		const moves = line.diffs as unknown as ContactMove[];
		return moves.filter(({ field, before }) => customer[field] !== before);
	}
}
