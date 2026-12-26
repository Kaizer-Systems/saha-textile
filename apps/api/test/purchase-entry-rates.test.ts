import { GST_LAW, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchasingModule } from '../src/purchasing/purchasing.module';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Owner lock 12 Dec 2026 (item 4, coordinator's choice c): a purchase line's GST rate must be one RS-GST puts in force
 * on the supplier's bill date, their time of supply; otherwise the save is refused with the rate, the date and the
 * rates that would work.
 */
const templates = { ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] };
type Check = (this: unknown, entry: unknown) => Promise<void>;
const check = (PurchaseEntriesService.prototype as unknown as { refuseRatesNotInForce: Check }).refuseRatesNotInForce;
const entry = (billDate: string, ...rates: number[]) => ({
	billDate,
	freightGstRatePct: 0,
	lines: rates.map((gstRatePct, i) => ({ lineId: `l${i}`, gstRatePct })),
});

describe('a purchase line’s GST rate on the bill date', () => {
	it('passes a rate in force that day, 12% before 22 September 2025 and 40% after', async () => {
		await expect(check.call({ templates }, entry('2025-09-21', 12, 5))).resolves.toBeUndefined();
		await expect(check.call({ templates }, entry('2025-09-22', 40, 0))).resolves.toBeUndefined();
	});

	it('refuses each line whose rate is not in force, saying the rates that would work', async () => {
		await expect(check.call({ templates }, entry('2025-09-22', 5, 12))).rejects.toMatchObject({
			response: {
				message: 'gst_rate_not_in_force',
				issues: [
					{
						path: ['gst_rate_not_in_force', 'l1'],
						code: 'gst_rate_not_in_force',
						message: expect.stringContaining("12% isn't a GST rate on 2025-09-22"),
						params: { rate: 12, dayOn: '2025-09-22', rates: expect.stringContaining('5%, ') },
					},
				],
			},
		});
	});

	it('refuses the freight’s rate when it is not in force on the bill date (owner lock: no cap in the contract)', async () => {
		await expect(
			check.call({ templates }, { ...entry('2025-09-21', 5), freightGstRatePct: 40 }),
		).rejects.toMatchObject({
			response: {
				issues: [
					{
						path: ['gst_rate_not_in_force', 'freight'],
						message: expect.stringContaining("40% isn't a GST rate on 2025-09-21"),
					},
				],
			},
		});
		await expect(
			check.call({ templates }, { ...entry('2025-09-22', 5), freightGstRatePct: 40 }),
		).resolves.toBeUndefined();
	});

	it('writes a dash for the rates when the rule set has none on that day', async () => {
		await expect(
			check.call({ templates: { ruleSetEntries: async () => [] } }, entry('2025-09-22', 5)),
		).rejects.toMatchObject({
			response: { issues: [{ params: { rate: 5, rates: '—' } }, { path: ['gst_rate_not_in_force', 'freight'] }] },
		});
	});

	it('checks nothing where no rule set is read (no templates service)', async () => {
		await expect(check.call({ templates: null }, entry('2025-09-22', 12))).resolves.toBeUndefined();
	});

	it('reads RS-GST through the purchasing module', () => {
		expect(Reflect.getMetadata('imports', PurchasingModule)).toContain(AccountsTemplatesModule);
	});
});
