import type { NotificationMessage } from '../ports/notification.port';
import type { NotOfferedCountry } from '../ports/countries-not-offered.port';

/** The country we don't offer that a mobile number belongs to, or null: Settings › Countries we don't offer, as it is now. */
export interface MobileCountryCheck {
	notOfferedCountryOf(mobile: string): Promise<NotOfferedCountry | null>;
}

/** What the message log says of an SMS that was not sent for its country. */
export const SMS_COUNTRY_NOT_OFFERED = 'country not offered';

/**
 * Whether a message is an SMS to a number of a country we don't offer (owner, 24 Dec 2026). MSG91 has no route there, so
 * no sender tries one; the message's email is its own send and still goes. A sender with no list to ask holds nothing.
 */
export async function smsCountryNotOffered(
	message: Pick<NotificationMessage, 'channel' | 'destination'>,
	countries: MobileCountryCheck | null,
): Promise<boolean> {
	return (
		message.channel === 'sms' && !!countries && (await countries.notOfferedCountryOf(message.destination)) !== null
	);
}
