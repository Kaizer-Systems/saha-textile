import type { ContactField, Customer } from '@saha-textile/contracts';
import type { NotificationMessage } from '@saha-textile/core-domain';

/**
 * The warnings a change of sign-in email or mobile sends to the details the account held BEFORE it: the one rule for
 * a change the customer makes (`ContactChangeService`) and one staff make for them (`CustomerLifecycleService`).
 * `customer` is the account as it was before the change.
 */
export function contactChangeWarnings(
	customer: Pick<Customer, 'id' | 'email' | 'phone'>,
	field: ContactField,
	newValue: string,
): NotificationMessage[] {
	const warnings: NotificationMessage[] = [];
	const warn = (channel: 'email' | 'sms', destination: string, variables: Record<string, string>) =>
		warnings.push({
			channel,
			category: 'transactional',
			templateKey: 'contact_change_requested',
			destination,
			userId: customer.id,
			// The new value is deliberately NOT a variable: this message goes to the person an attacker is trying to
			// displace, and it should not hand them a confirmed alternative contact for the victim if they are reading
			// it. Only a recognisable part goes: the new number's last 4 digits, the new address's first 2 letters.
			variables,
		});

	if (field === 'email') {
		if (customer.email) warn('email', customer.email, emailWarning(field, maskEmail(newValue)));
	} else {
		const last4 = lastFourDigits(newValue);
		// The DLT template mobile_change_alert ("…to one ending {#num#}…") is in MSG91 as "##var##": digits only.
		if (customer.phone) warn('sms', customer.phone, { var: last4 });
		if (customer.email) warn('email', customer.email, emailWarning(field, `one ending ${last4}`));
	}
	return warnings;
}

/** What the registered email names after "change the": "…change the mobile number on your account to one ending 4417". */
const FIELD_WORDS: Readonly<Record<ContactField, string>> = { email: 'email address', phone: 'mobile number' };

/** The variables of the email `saha_textile_email_contact_change_requested`: `{{field}}` and `{{masked_value}}`. */
function emailWarning(field: ContactField, maskedValue: string): Record<string, string> {
	return { field: FIELD_WORDS[field], masked_value: maskedValue };
}

/**
 * Enough of the new value to recognise it, not enough to reuse it.
 *
 * The warning has to say what is being changed to, or it cannot be acted on; it must not hand a
 * reader a working address for the account holder.
 */
function maskEmail(value: string): string {
	const [local = '', domain = ''] = value.split('@');
	return `${local.slice(0, 2)}•••@${domain}`;
}

/** A number's last 4 digits, the only part of a new mobile number the warning shows (SMS and email alike). */
function lastFourDigits(value: string): string {
	return value.replace(/\D/g, '').slice(-4);
}
