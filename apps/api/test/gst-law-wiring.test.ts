import { Reflector } from '@nestjs/core';
import { GST_LAW, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { GstRatesController } from '../src/gst/gst-rates.controller';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstModule } from '../src/gst/gst.module';
import { ReturnsModule } from '../src/returns/returns.module';

/**
 * Owner lock 12 Dec 2026: the GST returns, the credit-note limit and the purchase forms' rate list read GST's law
 * values from the RS-GST rule set, so the modules that read them get the templates service (an optional one missing
 * would read no rule at all), and the admin asks the API for the rates instead of keeping its own list.
 */
describe('the modules that read RS-GST', () => {
	it('import the accounts templates module', () => {
		expect(Reflect.getMetadata('imports', GstModule)).toContain(AccountsTemplatesModule);
		expect(Reflect.getMetadata('imports', ReturnsModule)).toContain(AccountsTemplatesModule);
	});
});

describe('the GST rates a bill line can carry', () => {
	const service = () => {
		const templates = {
			ruleSetEntries: vi.fn(async (_code: string) => [...GST_LAW.entries, ...LAW_YEARS.entries]),
		};
		const blank = {} as never;
		const gst = new GstReturnsService(
			blank,
			blank,
			blank,
			blank,
			blank,
			blank,
			templates,
			blank,
			blank,
			blank,
			blank,
			blank,
		);
		return { gst, templates };
	};

	it('are those in force on the bill’s date: 12% to 21 September 2025, 40% from the next day', async () => {
		const { gst, templates } = service();
		const before = (await gst.rates({ on: '2025-09-21' })).rates;
		const after = (await gst.rates({ on: '2025-09-22' })).rates;
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-GST');
		expect(before).toContain(12);
		expect(before).not.toContain(40);
		expect(after).toContain(40);
		expect(after).not.toContain(12);
		// Without a day: every rate the set lists.
		expect((await gst.rates({})).rates).toEqual(expect.arrayContaining([12, 40]));
	});

	it('are read by anyone who enters purchases or reads the accounts', async () => {
		const rates = vi.fn(async () => ({ rates: [5] }));
		const controller = new GstRatesController({ rates } as never);
		expect(await controller.rates({ on: '2026-05-01' })).toEqual({ rates: [5] });
		expect(rates).toHaveBeenCalledWith({ on: '2026-05-01' });
		expect(new Reflector().get(PERMISSIONS_KEY, GstRatesController.prototype.rates)).toEqual([
			['purchase.index', 'accounts.index'],
		]);
	});
});
