import { BadRequestException } from '@nestjs/common';
import type { PhoneReadingPort } from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';

/**
 * The phone an account is saved with: the number read from what was typed, never the text itself. Sign-up, a changed
 * number and the admin's two saves ask here, so one phone is one text wherever it is saved, and the unique index can tell
 * that it is taken. What can't be read as a number is refused at the box it was typed in (`path`).
 */
export function phoneToSave(phones: PhoneReadingPort, typed: string, path: string): string {
	const number = phones.numberOf(typed);
	if (number === null)
		throw new BadRequestException(
			codedRefusal('phone_number_is_invalid', 'That can’t be read as a phone number', path),
		);
	return number;
}
