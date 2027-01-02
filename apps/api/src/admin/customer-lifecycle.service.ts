import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { type AuditLog, type Customer, OAuthProvider } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type AuditLogRepository,
	type AuthIdentity,
	type AuthIdentityRepository,
	type AuthSessionRepository,
	type CustomerRepository,
	DuplicateIdentifierError,
	type EmailVerificationTokenRepository,
	type OtpChallengeRepository,
	type PasswordResetTokenRepository,
	type PendingContactChangeRepository,
	type PhoneReadingPort,
	type SignInAddressChange,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
	type WalletRepository,
} from '@saha-textile/core-domain';

import { phoneToSave } from '../auth/account-phone';
import { ContactChangeNotices } from '../auth/contact-change-notices';
import { domainRefusal } from '../auth/domain-refusal';
import { codedRefusal, namesInWords, refuseOlderCopy } from '../common/coded-refusal';
import { MarketingConsentService } from '../consent/marketing-consent.service';
import { CountryOffer } from '../countries/country-offer';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	AUTH_IDENTITY_REPOSITORY,
	AUTH_SESSION_REPOSITORY,
	CUSTOMER_REPOSITORY,
	EMAIL_VERIFICATION_TOKEN_REPOSITORY,
	OTP_CHALLENGE_REPOSITORY,
	PASSWORD_RESET_TOKEN_REPOSITORY,
	PENDING_CONTACT_CHANGE_REPOSITORY,
	PHONE_NUMBERS_PORT,
	TRANSACTION_MANAGER,
	WALLET_REPOSITORY,
} from '../infra/tokens';

/** How much of what let a customer in was ended. */
interface EndedAccess {
	sessions: number;
	links: number;
	codes: number;
}

/** Who asked, for the audit row. */
export interface LifecycleActor {
	actorUserId: string;
	requestId: string | null;
}

/** The rest of a saved customer form, which goes in the same step as the address it changes. */
export interface CustomerFormRest {
	/** `updatedAt` of the customer as the form was filled from them. */
	expectedUpdatedAt: string | null;
	save(): Promise<Customer>;
}

/**
 * Customer soft delete and restore — the recycle bin (`DEC-CUSTOMER-SOFT-DELETE-OPS`) and the
 * provider-identity release (`DEC-SOFT-DELETED-IDENTITY-REUSE`).
 *
 * Split from `AdminCustomersService` because both operations reach well past the customer row:
 * sessions, single-use links, one-time codes, provider links and the audit log. The directory
 * service stays about the directory.
 *
 * ## What a delete commits together
 *
 * The status flip (which also bumps the token version), the provider release, the end of the
 * customer's offers, sessions, links and codes, and the audit row are ONE transaction: a customer
 * must never be deleted with their Google link still attached, nor lose the link without the
 * record of whose it was. Nor may a session or an offer outlive the delete: a server that stopped
 * between the two would leave the sessions to work again after a restore, and nothing would look
 * for them.
 */
@Injectable()
export class CustomerLifecycleService {
	private readonly logger = new Logger('CustomerLifecycleService');

	constructor(
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(AUTH_IDENTITY_REPOSITORY) private readonly identities: AuthIdentityRepository,
		@Inject(AUTH_SESSION_REPOSITORY) private readonly sessions: AuthSessionRepository,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY) private readonly resets: PasswordResetTokenRepository,
		@Inject(EMAIL_VERIFICATION_TOKEN_REPOSITORY) private readonly verifications: EmailVerificationTokenRepository,
		@Inject(OTP_CHALLENGE_REPOSITORY) private readonly otps: OtpChallengeRepository,
		@Inject(PENDING_CONTACT_CHANGE_REPOSITORY) private readonly contactChanges: PendingContactChangeRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(PHONE_NUMBERS_PORT) private readonly phones: PhoneReadingPort,
		/** A closed account's offers stop, by email and SMS (consent brief, 23 Dec 2026). */
		@Optional() @Inject(MarketingConsentService) private readonly consents: MarketingConsentService | null = null,
		/**
		 * Warns the details an account held before staff changed its sign-in address. Without it the change is
		 * refused (`changeSignInAddress`): an address is never moved with nobody told.
		 */
		@Optional() @Inject(ContactChangeNotices) private readonly notices: ContactChangeNotices | null = null,
		/** Settings › Countries we don't offer: a new mobile is refused, unless the account already has one of that country. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
		/** What a customer still has with us, asked before a delete (A-36). The app always wires both. */
		@Inject(WALLET_REPOSITORY)
		private readonly wallets: Pick<WalletRepository, 'takeTurn' | 'balance'> | null = null,
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'listUnsettledOfCustomer'> | null = null,
	) {}

	/**
	 * Staff change a customer's sign-in email or mobile (the customer rang: the old address is lost, or was typed
	 * wrongly). Whoever holds the new address can sign in with a code sent to it, so this is the one admin action that
	 * hands an account to somebody else, and it is treated as that.
	 *
	 * ## What commits together, and what follows it
	 *
	 * ONE transaction: the guarded write (the new value, its "proved" flag cleared because nobody has proved the new
	 * address, the token version raised so every access token is dead on its next request), the audit row naming
	 * the staff member, the old value and the new, and the warning that waits to be sent. An address never moves without its record, and a record is never
	 * written for a move that did not happen. The write is made only while the account still holds the value read
	 * here, so two saves at once, or on two API copies, change it once, write one row and send one warning.
	 *
	 * In the same transaction every session ends; unused reset, activation and "verify your email" links are spent, so a
	 * link mailed to the old address opens nothing; open codes to the old details are spent; a change the customer had
	 * in flight is dropped; and offers to the changed channel stop (its yes named the old address). Access is ended once
	 * more after the commit (each step is idempotent), for what was started while the transaction ran. After it the old
	 * details are warned by the same message a customer's own change sends, which shows only a recognisable part of the
	 * new value; when this server stops first, another copy sends it.
	 *
	 * `form` is the rest of the form the change came with, the name and the status. It is saved in the same transaction, also
	 * when no address changes: a refusal anywhere leaves the whole form unsaved. A form filled before somebody else's save is
	 * refused, or the address that save took off the account would come back with it.
	 *
	 * Refused when the warning cannot be sent from this process at all (no notifier wired): never a silent change.
	 */
	async changeSignInAddress(
		customerId: string,
		wanted: { email?: string; phone?: string },
		actor: LifecycleActor,
		form?: CustomerFormRest,
	): Promise<Customer> {
		const before = await this.customers.findById(customerId);
		if (!before || before.status === 'deleted')
			throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));

		const email = wanted.email?.trim().toLowerCase();
		const phone =
			wanted.phone === undefined || this.sameNumber(wanted.phone, before.phone)
				? undefined
				: phoneToSave(this.phones, wanted.phone, 'phone');
		const change: SignInAddressChange = {
			...(email !== undefined && email !== before.email ? { email: { from: before.email, to: email } } : {}),
			...(phone !== undefined ? { phone: { from: before.phone, to: phone } } : {}),
		};
		if (!change.email && !change.phone) {
			return form ? this.transactions.withTransaction(() => this.saveRest(customerId, form)) : before;
		}
		const notices = this.notices;
		if (!notices) {
			throw domainRefusal('customer_contact_change_unavailable', 'The sign-in address cannot be changed here');
		}

		if (change.phone) await this.countries?.refuseMobile(change.phone.to, 'phone', change.phone.from);
		// The courtesy check: a clear answer before any write. The unique index below is still the arbiter.
		if (change.email) {
			const holder = await this.customers.findByEmail(change.email.to);
			if (holder && holder.id !== customerId) {
				throw new ConflictException(
					codedRefusal('customer_identifier_taken', 'A customer with that email already exists', 'email'),
				);
			}
		}

		const at = new Date().toISOString();
		// Access ends in the step of the write. Unlike a delete, the account stays usable after this change, and a
		// session's refresh mints a new access token from the raised token version: a session or a code of the old
		// details that outlived the write would live on.
		let after: { customer: Customer; ended: EndedAccess; warning: WaitingMessage } | null;
		try {
			after = await this.transactions.withTransaction(async (context) => {
				// Before the address moves, so the form's copy is compared with the customer as they were.
				if (form) await this.saveRest(customerId, form);
				const row = await this.customers.changeSignInAddress(customerId, change);
				// Another save moved it in the same moment: that save wrote the row and sends the warning.
				if (!row) return null;
				const line = this.entry(actor, customerId, 'customer.contact.change', 'warn', at, [
					...(change.email ? [{ field: 'email', before: change.email.from, after: change.email.to }] : []),
					...(change.phone ? [{ field: 'phone', before: change.phone.from, after: change.phone.to }] : []),
				]);
				await this.audit.append(line, context);
				const warning = ContactChangeNotices.made(customerId, line.id);
				await notices.keep(warning, context);
				const ended = await this.revokeAccess(before, at);
				if (change.email) await this.consents?.contactChanged(customerId, 'email', change.email.to);
				if (change.phone) await this.consents?.contactChanged(customerId, 'sms', change.phone.to);
				return { customer: row, ended, warning };
			});
		} catch (error) {
			if (error instanceof DuplicateIdentifierError) {
				throw domainRefusal('customer_identifier_taken', 'Another customer already holds that email or phone');
			}
			throw error;
		}
		if (!after) {
			const current = await this.customers.findById(customerId);
			if (!current || current.status === 'deleted')
				throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
			return current;
		}

		// Again after the commit: whatever was started while the step ran, which its own pass did not see.
		const { customer, ended } = after;
		const again = await this.revokeAccess(before, at);
		const revoked = {
			sessions: ended.sessions + again.sessions,
			links: ended.links + again.links,
			codes: ended.codes + again.codes,
		};
		// Like the customer's own change: a bounced warning does not undo a change already made and recorded. Each send is
		// kept in the outbox, so a failed delivery is visible there.
		await notices.send(after.warning);
		this.logger.log(
			`Customer ${customerId} sign-in ${[change.email && 'email', change.phone && 'mobile'].filter(Boolean).join(' and ')} ` +
				`changed by ${actor.actorUserId}: ${revoked.sessions} session(s), ${revoked.links} link(s), ` +
				`${revoked.codes} code(s) ended`,
		);
		return customer;
	}

	/**
	 * Whether a mobile number sent with the customer form is the one the account holds, written another way. The form
	 * sends the number on every save, built from its own country code and digits, so a stored `+91 98300 12345` and a
	 * sent `+919830012345` are the same number, and so are a stored `+4407700900123` and a sent `+447700900123`: treating
	 * them as a change would sign the customer out and warn them on every save of their name.
	 */
	private sameNumber(sent: string, held: string | null): boolean {
		if (held === null) return false;
		if (sent.replace(/\D/g, '') === held.replace(/\D/g, '')) return true;
		const number = this.phones.numberOf(sent);
		return number !== null && number === this.phones.numberOf(held);
	}

	/** The rest of a form, in the step this is called in: refused when somebody saved the customer since it was filled. */
	private async saveRest(customerId: string, form: CustomerFormRest): Promise<Customer> {
		const now = await this.customers.findById(customerId);
		refuseOlderCopy(form.expectedUpdatedAt, now?.updatedAt ?? null);
		return form.save();
	}

	async softDelete(customerId: string, actor: LifecycleActor): Promise<Customer> {
		const before = await this.customers.findById(customerId);
		if (!before || before.status === 'deleted')
			throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));

		const at = new Date().toISOString();
		const { deleted, released, revoked } = await this.transactions.withTransaction(async (context) => {
			await this.refuseUnsettled(customerId, context);
			const row = await this.customers.softDelete(customerId, at);
			// Lost a race with another delete: nothing was changed, so nothing is released.
			if (!row) throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));

			const links = await this.identities.releaseForSubject('customer', customerId, OAuthProvider.options);
			await this.audit.append(
				this.entry(
					actor,
					customerId,
					'customer.delete',
					'warn',
					at,
					[
						{ field: 'status', before: before.status, after: 'deleted' },
						...(links.length > 0
							? [{ field: 'identities', before: links.map((link) => link.provider), after: [] }]
							: []),
					],
					{ releasedIdentities: links.map(releasedIdentity) },
				),
				context,
			);
			await this.consents?.accountClosed(customerId);
			return { deleted: row, released: links, revoked: await this.revokeAccess(before, at) };
		});

		this.logger.log(
			`Customer ${customerId} soft-deleted: ${released.length} provider link(s) released, ` +
				`${revoked.sessions} session(s), ${revoked.links} link(s), ${revoked.codes} code(s) revoked`,
		);
		return deleted;
	}

	/**
	 * Audit A-36: a customer we owe money, or whose orders are not finished, is not deleted: what came back later would land
	 * in the wallet of an account nobody can open. The wallet's turn is taken first, so money that comes in at the same
	 * moment is either seen here or comes after the delete, never lost between the two.
	 */
	private async refuseUnsettled(customerId: string, context: TransactionContext): Promise<void> {
		await this.wallets?.takeTurn(customerId, context);
		if (((await this.wallets?.balance(customerId, context)) ?? 0) > 0) {
			throw new ConflictException(
				codedRefusal('customer_wallet_has_money', 'The wallet still holds money', 'customer'),
			);
		}
		const orders = (await this.orders?.listUnsettledOfCustomer(customerId)) ?? [];
		if (orders.length > 0) {
			const numbers = namesInWords(orders.map((order) => order.orderNumber));
			throw new ConflictException(
				codedRefusal('customer_orders_open', 'Orders are not finished', 'customer', { orders: numbers }),
			);
		}
	}

	/**
	 * Brings a deleted customer back with the status they had.
	 *
	 * Released provider links do NOT come back (owner choice 2026-11-03): the customer reconnects
	 * Google or Facebook from their account page. Email, phone and password do come back — they
	 * never left the row — unless another live customer has taken the email or phone since, in
	 * which case the restore is refused and says which.
	 *
	 * Offers by email and SMS stay off on purpose, though the address in their record is the account's own again: deleting
	 * the account ended the customer's yes (`accountClosed`), and only the customer can give a new one.
	 */
	async restore(customerId: string, actor: LifecycleActor): Promise<Customer> {
		const before = await this.customers.findById(customerId);
		if (!before || before.status !== 'deleted')
			throw new NotFoundException(
				codedRefusal('deleted_customer_not_found', 'Deleted customer not found', 'customer'),
			);

		// The courtesy check: a clear answer before any write. The unique index below is still the
		// arbiter, because somebody can sign up with the address between this read and the write.
		if (before.email && (await this.customers.findByEmail(before.email))) throw identifierTaken('email');
		// A mobile is asked for as the number read from it too: the index compares the texts alone.
		const phone = before.phone;
		if (phone && (await this.customers.findByPhone(this.phones.numberOf(phone) ?? phone, phone)))
			throw identifierTaken('phone');

		const at = new Date().toISOString();
		try {
			return await this.transactions.withTransaction(async (context) => {
				const restored = await this.customers.restore(customerId);
				if (!restored)
					throw new NotFoundException(
						codedRefusal('deleted_customer_not_found', 'Deleted customer not found', 'customer'),
					);
				await this.audit.append(
					this.entry(actor, customerId, 'customer.restore', 'warn', at, [
						{ field: 'status', before: 'deleted', after: restored.status },
					]),
					context,
				);
				return restored;
			});
		} catch (error) {
			if (error instanceof DuplicateIdentifierError) throw identifierTaken(error.field);
			throw error;
		}
	}

	/**
	 * Everything that could still let the departed customer in, or reach them.
	 *
	 * Codes are ended by the customer's id, as the customer's own change of address does: each one sent for the account
	 * carries it, whichever address it went to, including the NEW address of a contact change in flight, which this
	 * customer had not proved and somebody else may now register. The addresses themselves would end nothing: a code
	 * is stored under a hash of its address.
	 */
	private async revokeAccess(customer: Customer, at: string): Promise<EndedAccess> {
		const pending = await this.contactChanges.findByCustomerId(customer.id);
		const sessions = await this.sessions.revokeAllForUser(customer.id, 'admin_action', at);
		const links =
			(await this.resets.revokeAllForUser(customer.id, at)) +
			(await this.verifications.revokeAllForUser(customer.id, at));
		const codes = await this.otps.revokeOpenFor({ userId: customer.id, identifiers: [] }, at);
		if (pending) await this.contactChanges.deleteByCustomerId(customer.id);

		return { sessions, links, codes };
	}

	private entry(
		actor: LifecycleActor,
		customerId: string,
		action: string,
		severity: AuditLog['severity'],
		at: string,
		diffs: AuditLog['diffs'],
		metadata: AuditLog['metadata'] = {},
	): AuditLog {
		return {
			id: `audit_${randomUUID()}`,
			actorUserId: actor.actorUserId,
			targetUserId: customerId,
			audience: 'admin',
			action,
			entityType: 'customer',
			entityId: customerId,
			severity,
			// Account removal and recovery are security events: kept for the seven-year tier.
			retentionTier: 'financial_security',
			diffs,
			metadata,
			requestId: actor.requestId,
			ipHash: null,
			userAgentHash: null,
			createdAt: at,
		};
	}
}

/**
 * The history the owner asked the audit log to keep: which provider account was attached, and
 * since when. The provider's email snapshot is left out — the customer row still holds the
 * account's email, and the audit trail does not need a second copy.
 */
function releasedIdentity(link: AuthIdentity): Record<string, string> {
	return { provider: link.provider, providerSubject: link.providerSubject, linkedAt: link.linkedAt };
}

function identifierTaken(field: 'email' | 'phone') {
	const reason =
		`This customer's ${field} now belongs to another customer, so it can't be restored. ` +
		`Change the ${field} on that account first.`;
	return field === 'email'
		? domainRefusal('customer_restore_email_taken', reason)
		: domainRefusal('customer_restore_phone_taken', reason);
}
