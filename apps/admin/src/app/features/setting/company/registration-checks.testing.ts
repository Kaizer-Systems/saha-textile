import { REGISTRATION_LIMITS, registrationChecks } from '@saha-textile/core-domain/company';

import type { RegistrationChecks, RegistrationChecksQuery } from '@saha-textile/contracts';

/** For specs only: what the API answers a registration form with the limits the app ships installed. */
export const checksAnswer = (
	asked: RegistrationChecksQuery,
	over: Partial<RegistrationChecks> = {},
): RegistrationChecks => ({
	day: asked.day,
	set: { code: 'RS-LIMITS', version: 5 },
	someNewer: false,
	...registrationChecks(asked.turnover, asked.state ?? '', asked.day, REGISTRATION_LIMITS),
	...over,
});
