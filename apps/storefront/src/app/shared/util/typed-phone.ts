import type { AbstractControl, ValidationErrors } from '@angular/forms';

import { normalisePhone } from '@saha-textile/contracts/values';
import { phoneNumberFrom } from '@saha-textile/core-domain/order-rules';

/** India's phone code, and the picker's own while no list has come. */
const INDIA = '91';

/**
 * A phone typed beside a phone-code picker, as an account keeps it (`+919830012345`); null when it can't be read as a
 * number of that code. Read by the rules the other forms use (`normalisePhone`, `phoneNumberFrom`): spaces, dashes and
 * Bengali digits are fine, an Indian number may start with 0 or 91, and one typed with its own + keeps its own code.
 */
export function typedPhone(phoneCode: string | null | undefined, typed: string | null | undefined): string | null {
	const code = phoneCode || INDIA;
	const text = (typed ?? '').trim();
	const phone = phoneNumberFrom(code === INDIA || text.startsWith('+') ? text : `+${code}${text}`, normalisePhone);
	return phone && `+${phone.countryCallingCode}${phone.number}`;
}

/**
 * For the phone box of a form whose picker is `country_code`: what is wrong with the number, as the key of its words.
 * An empty box is left to `Validators.required`. The form checks the box again when the picker changes.
 */
export function typedPhoneValidator(box: AbstractControl<string | null>): ValidationErrors | null {
	const code = box.parent?.get('country_code')?.value as string | null | undefined;
	if (!box.value || typedPhone(code, box.value)) return null;
	return { phone: (code || INDIA) === INDIA ? 'gc_mobile_india' : 'gc_mobile_abroad' };
}
