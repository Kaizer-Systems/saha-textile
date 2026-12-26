import { Inject, Injectable } from '@nestjs/common';
import type {
	AccountLinkErrorCode,
	ActivateCustomerRequest,
	ActivationReadResponse,
	Customer,
	EmailVerificationToken,
	PasswordResetToken,
} from '@saha-textile/contracts';
import type {
	CustomerAuthRepository,
	CustomerRepository,
	EmailVerificationTokenRepository,
	PasswordResetTokenRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { type ConsentRequestMeta, MarketingConsentService } from '../consent/marketing-consent.service';
import {
	CUSTOMER_AUTH_REPOSITORY,
	CUSTOMER_REPOSITORY,
	EMAIL_VERIFICATION_TOKEN_REPOSITORY,
	PASSWORD_RESET_TOKEN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { AuthService } from './auth.service';
import { domainRefusal } from './domain-refusal';
import { assertPasswordAcceptable } from './password-policy';

const LINK_WORDS: Readonly<Record<AccountLinkErrorCode, string>> = {
	link_used: 'This link has already been used.',
	link_expired: 'This link has expired.',
	link_invalid: 'This link no longer works. Please ask for a new one.',
};

/** A link refused for the shop's toast. The three reasons say nothing about whose account it is. */
export const linkRefusal = (code: AccountLinkErrorCode) => domainRefusal(code, LINK_WORDS[code]);

/** Why a link row would do nothing at `now`: spent, past its usable time, or none of the above (null). */
export function linkProblem(
	row: Pick<PasswordResetToken | EmailVerificationToken, 'consumedAt' | 'expiresAt' | 'usableUntil'>,
	now: string,
): AccountLinkErrorCode | null {
	if (row.consumedAt) return 'link_used';
	return (row.usableUntil ?? row.expiresAt) <= now ? 'link_expired' : null;
}

/** Whether the account still holds the address the link was sent to: the link proves that address and no other. */
const holdsTheAddress = (row: PasswordResetToken, customer: Customer): boolean =>
	!row.sentTo || row.sentTo === (row.channel === 'sms' ? customer.phone : customer.email);

/**
 * Activating an account staff created (consent brief, owner's flow of 23 Dec 2026; question 6 A with an optional
 * password). The link opens the sign-up form filled in and disabled; Activate Account takes the terms box (needed), the
 * offers box (optional) and, if wanted, a password typed twice.
 *
 * In ONE transaction: the link is claimed (only while unused, usable and the account still waiting), the account's
 * other activation links end, the account turns active (an account staff blocked stays blocked: refused, and the claim
 * rolls back), only the address the link came to is marked proven, the terms row is written and, when ticked, both offer
 * switches turn on. A used, expired or unknown link changes nothing and says which, for the toast.
 */
@Injectable()
export class ActivationService {
	constructor(
		private readonly auth: AuthService,
		private readonly consents: MarketingConsentService,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY) private readonly resets: PasswordResetTokenRepository,
		@Inject(EMAIL_VERIFICATION_TOKEN_REPOSITORY) private readonly verifications: EmailVerificationTokenRepository,
		@Inject(CUSTOMER_AUTH_REPOSITORY) private readonly customerAuth: CustomerAuthRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/** The activation link's row, or the reason it would do nothing. */
	private async openActivation(token: string): Promise<PasswordResetToken> {
		const row = await this.auth.findByHash(token, (hash) => this.resets.findByHash(hash));
		if (row?.purpose !== 'activation' || row.audience !== 'storefront') throw linkRefusal('link_invalid');
		const problem = linkProblem(row, new Date().toISOString());
		if (problem) throw linkRefusal(problem);
		return row;
	}

	/** What the activation page shows. Opening a link changes nothing and does not use it up. */
	async read(token: string): Promise<ActivationReadResponse> {
		const row = await this.openActivation(token);
		const customer = await this.customers.findById(row.userId);
		if (customer?.status !== 'pending' || !holdsTheAddress(row, customer)) throw linkRefusal('link_invalid');
		const proves = row.channel ?? 'email';
		return {
			displayName: customer.displayName ?? null,
			email: customer.email ?? null,
			phone: customer.phone ?? null,
			proves,
			emailVerified: customer.emailVerified || proves === 'email',
			phoneVerified: customer.phoneVerified || proves === 'sms',
			terms: await this.consents.currentTerms(),
		};
	}

	/** Activate Account. Answers the account to sign in. */
	async activate(body: ActivateCustomerRequest, meta: ConsentRequestMeta): Promise<{ userId: string }> {
		// Everything the caller can get wrong is checked before the link is touched, so it is never burnt by a mistake.
		if (body.password) assertPasswordAcceptable(body.password);
		const terms = await this.consents.termsShown(body.termsVersions);
		if (body.offers) this.consents.wording('offers_box', meta.locale, body.offersWording?.date);
		const row = await this.openActivation(body.token);

		const userId = await this.transactions.withTransaction(async () => {
			const now = new Date().toISOString();
			const claimed = await this.resets.claimActivation(row.tokenHash, now);
			// Pressed twice, on two devices or on two servers: the other one claimed it first.
			if (!claimed) throw linkRefusal('link_used');
			if (!(await this.customerAuth.activatePending(claimed.userId))) throw linkRefusal('link_invalid');
			await this.resets.endActivations(claimed.userId, now, 'used', claimed.id);
			// The account was just turned active, so it is there; a link goes only to an address the account has.
			const customer = (await this.customers.findById(claimed.userId)) as Customer;
			// Only the address the link came to is proven by it (an SMS link never proves the email), and only while
			// the account still holds it: staff may have corrected it since the link was sent.
			const marked =
				holdsTheAddress(claimed, customer) &&
				(claimed.channel === 'sms'
					? await this.customerAuth.markPhoneVerified(customer.id, customer.phone as string)
					: await this.customerAuth.markEmailVerified(customer.id, customer.email as string));
			if (!marked) throw linkRefusal('link_invalid');
			await this.consents.afterAccountCreated({
				customer,
				source: 'activation',
				terms,
				offers: body.offers,
				offersWording: body.offersWording,
				meta,
			});
			return customer.id;
		});
		// After the commit: setting a password also moves the account's token version, which a write outside the
		// transaction must not do while the transaction holds the account. The account works without one (a one-time
		// code, Google or Facebook signs in).
		if (body.password) {
			await this.customerAuth.setPasswordHash(userId, await this.auth.hashPassword(body.password));
		}
		return { userId };
	}

	/**
	 * The "verify your email" link (consent brief, under the owner's link rules): the email is marked proven; the answer
	 * is the account, or why the link did nothing.
	 */
	async verifyEmail(token: string): Promise<{ userId: string }> {
		const row = await this.auth.findByHash(token, (hash) => this.verifications.findByHash(hash));
		if (!row) throw linkRefusal('link_invalid');
		const problem = linkProblem(row, new Date().toISOString());
		if (problem) throw linkRefusal(problem);
		// Claimed in one step; losing that race means the other tap used it.
		const outcome = await this.auth.completeEmailVerification(token);
		if (outcome !== 'verified') throw linkRefusal(outcome === 'used' ? 'link_used' : 'link_invalid');
		return { userId: row.userId };
	}
}
