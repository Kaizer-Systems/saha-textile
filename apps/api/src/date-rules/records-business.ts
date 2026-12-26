import { Injectable } from '@nestjs/common';
import type { AGREEMENT_DATE_FIELDS, DateFieldId } from '@saha-textile/contracts';
import type { DateRecordFacts } from '@saha-textile/core-domain';

import type { DateReader } from './date-records';

type AgreementField = Extract<DateFieldId, (typeof AGREEMENT_DATE_FIELDS)[number]>;

/** An agreement holds from the day it was signed, so it can't end before it. */
export const agreementEnd = (signedOn: string): DateRecordFacts => ({
	follows: [{ event: 'agreementSigned', on: signedOn }],
});

/**
 * The days of the written agreement on a business. Both stand in one form, which gives the end's calendar the signing day
 * it holds, so a read here has nothing of its own to add.
 */
@Injectable()
export class BusinessDateRecords {
	readonly readers: Readonly<Record<AgreementField, DateReader>>;

	constructor() {
		const inTheForm: DateReader = {
			ask: ['business.settle'],
			enter: 'business.settle',
			place: null,
			read: async () => ({}),
		};
		this.readers = { 'businessAgreement.signedOn': inTheForm, 'businessAgreement.validUntil': inTheForm };
	}
}
