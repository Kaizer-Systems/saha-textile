import { LIMITS_V2, LIMITS_V3 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CompanyController } from '../src/company/company.controller';
import { CompanyService } from '../src/company/company.service';

/** SA-18: what a turnover sets for a GST registration, worked out with the limits the company has installed. */

function asking(installed: { version: number; entries: typeof LIMITS_V3.entries } | null) {
	const installedRuleSet = vi.fn(async (code: string) => installed && { code, ...installed });
	const service = new CompanyService({} as never, {} as never, { installedRuleSet } as never, {} as never);
	return { installedRuleSet, routes: new CompanyController(service) };
}

describe('GET admin/company/registration-checks', () => {
	it('answers each check with its limit, the installed version and the day', async () => {
		const { routes, installedRuleSet } = asking({ version: 3, entries: LIMITS_V3.entries });
		const answer = await routes.registrationChecks({ turnover: 6_240_000, state: '19', day: '2026-05-08' });
		expect(installedRuleSet).toHaveBeenCalledWith('RS-LIMITS');
		expect(answer).toMatchObject({
			day: '2026-05-08',
			set: { code: 'RS-LIMITS', version: 3 },
			someNewer: false,
			eInvoice: { key: 'einvoice_turnover', holds: false },
			quarterly: { key: 'qrmp_turnover', holds: true },
			composition: { key: 'composition_turnover', holds: true },
			hsnDigits: 6,
		});
		expect(answer.composition.lowerINR).toBeLessThan(answer.composition.limitINR as number);
	});

	it('reads a changed limit from the company’s own version', async () => {
		const entries = LIMITS_V3.entries.map((entry) =>
			entry.key === 'qrmp_turnover' ? { ...entry, limitINR: 5_000_000 } : entry,
		);
		const { routes } = asking({ version: 4, entries });
		const answer = await routes.registrationChecks({ turnover: 6_240_000, state: '19', day: '2026-05-08' });
		expect(answer.quarterly).toMatchObject({ holds: false, limitINR: 5_000_000 });
		expect(answer.set?.version).toBe(4);
	});

	it('says when a limit is not in the installed version yet, and names no set the company does not have', async () => {
		const older = asking({ version: 2, entries: LIMITS_V2.entries });
		const answer = await older.routes.registrationChecks({ turnover: 1, day: '2026-05-08' });
		expect([answer.someNewer, answer.set?.version, answer.quarterly.holds]).toEqual([true, 2, true]);
		const none = asking(null);
		expect(await none.routes.registrationChecks({ turnover: 1, day: '2026-05-08' })).toMatchObject({
			set: null,
			someNewer: false,
			quarterly: { holds: true },
		});
	});
});
