import { refused } from '@core/accounts/cash-short.testing';

import type { DateFieldId } from '@saha-textile/contracts';

/** For specs only: a day a year on, typed by a slip and refused by the API, under the field's older name if it kept one. */
export const dayRefused = (field: DateFieldId, code = 'date_after_today') =>
	refused(code, {
		field,
		why: 'after_today',
		sent: '2027-12-26', // law-values:allow an example day for specs
		boundary: '2026-12-26', // law-values:allow an example day for specs
		last: '2026-12-26', // law-values:allow an example day for specs
		today: '2026-12-26', // law-values:allow an example day for specs
	});

/** What staff read for it, in each language, after the field's own name. */
export const DAY_REFUSED_SAID = {
	en: '26 Dec 2027 is after today. Choose a day up to today, 26 Dec 2026.',
	bn: '26 ডিসেঃ 2027, যা আজকের পরে। আজ, 26 ডিসেঃ 2026 বা তার আগের একটি দিন বেছে নিন।',
} as const;
