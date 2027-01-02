import { randomInt } from 'node:crypto';

import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	STAFF_ID_TRIES,
	staffIdCandidate,
	staffIdLetters,
	type StaffIdReservationRepository,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { STAFF_ID_RESERVATION_REPOSITORY } from './access.tokens';

/**
 * Gives out staff IDs (Users and Roles round 2: `pamo4004`). The letters come from core's rule, the four digits from
 * the system's secure generator, and uniqueness from ONE reservation shared by invitations and accounts: a claim is
 * a single insert keyed by the ID, so two API copies drawing the same number end with one of them trying the next.
 * A candidate equal to someone's older username, or to the part of an email before the @, is passed over, so a
 * sign-in name never answers for two people.
 */
@Injectable()
export class StaffIdService {
	constructor(@Inject(STAFF_ID_RESERVATION_REPOSITORY) private readonly reservations: StaffIdReservationRepository) {}

	/**
	 * Claims a new ID for a person. Refused in words when the names hold no English letter, or (after a bounded
	 * number of tries) when no free number turned up.
	 */
	async reserve(input: {
		firstName: string;
		surname: string;
		reservedFor: 'invite' | 'account';
		refId: string;
	}): Promise<string> {
		const letters = staffIdLetters(input.firstName, input.surname);
		if (!letters)
			throw new BadRequestException(
				codedRefusal(
					'staff_id_needs_english_name',
					'Type the first name and surname in English letters: the staff ID is made from them.',
					'name',
				),
			);
		for (let attempt = 0; attempt < STAFF_ID_TRIES; attempt += 1) {
			const staffId = staffIdCandidate(letters, randomInt);
			if (await this.reservations.signInNameTaken(staffId)) continue;
			const claimed = await this.reservations.reserve({
				staffId,
				reservedFor: input.reservedFor,
				refId: input.refId,
				at: new Date().toISOString(),
			});
			if (claimed) return staffId;
		}
		throw new BadRequestException(
			codedRefusal('staff_id_unavailable', 'A staff ID could not be made just now. Please try again.', 'name'),
		);
	}
}
