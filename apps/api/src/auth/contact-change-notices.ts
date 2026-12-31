import { Inject, Injectable } from '@nestjs/common';
import type { ContactField, Customer } from '@saha-textile/contracts';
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
 * from its line in the edit log. Nothing is sent once a change that was only asked for is cancelled, started again
 * (that one has its own row) or run out, or once the account is closed.
 */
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
		waiting.sentBy('contact_change', (message) => this.warn(message));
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

	private async warn({ id, recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const customer = await this.customers.findById(recordId);
		if (!customer || customer.status === 'deleted') return 'done';
		const moves = about['auditId']
			? await this.movesOf(about['auditId'])
			: await this.stillAsked(customer, about['endsAt'] as string);
		// The account as it was: both details may have moved in one change.
		const before = { id: customer.id, email: customer.email, phone: customer.phone };
		for (const move of moves) before[move.field] = move.before;
		const messages = moves.flatMap(({ field, after }) =>
			contactChangeWarnings(before, field, after).map((message) => ({
				...message,
				idempotencyKey: `${id}:${field}:${message.channel}`,
			})),
		);
		const results = await Promise.all(messages.map((message) => this.notifications.send(message)));
		return results.some(({ status }) => status === 'queued') ? 'held' : 'done';
	}

	private async stillAsked(customer: Customer, endsAt: string): Promise<ContactMove[]> {
		const record = await this.pending.findByCustomerId(customer.id);
		if (record?.absoluteExpiresAt !== endsAt || Date.parse(record.expiresAt) <= Date.now()) return [];
		return [{ field: record.field, before: customer[record.field], after: record.newValue }];
	}

	/** What `CustomerLifecycleService.changeSignInAddress` recorded in the step that wrote the message down. */
	private async movesOf(auditId: string): Promise<ContactMove[]> {
		const line = await this.audit.findById(auditId);
		return (line?.diffs ?? []) as unknown as ContactMove[];
	}
}
