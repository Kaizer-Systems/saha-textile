import { Reflector } from '@nestjs/core';
import { GST_LAW, HSN_RATES, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CatalogModule } from '../src/catalog/catalog.module';
import { GstHsnRatesController, GstRatesController } from '../src/gst/gst-rates.controller';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstModule } from '../src/gst/gst.module';
import { InvoicingModule } from '../src/invoicing/invoicing.module';
import { PurchasingModule } from '../src/purchasing/purchasing.module';
import { ReturnsModule } from '../src/returns/returns.module';
import { TransfersModule } from '../src/transfers/transfers.module';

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

/**
 * Owner lock 12 Dec 2026: every GST rate by HSN and price band is RS-HSN-RATES rule data — invoices, branch transfers,
 * stock losses, purchase bills and the bundle checks read it through the templates service (a required one, so a
 * module that forgot it fails to start), and the purchase forms ask the API for the entries of a bill's date.
 */
describe('the GST rates by HSN and price band (RS-HSN-RATES)', () => {
	it('reach every module that rates a line', () => {
		for (const module of [InvoicingModule, TransfersModule, CatalogModule, PurchasingModule, GstModule])
			expect(Reflect.getMetadata('imports', module)).toContain(AccountsTemplatesModule);
	});

	it('are the entries in force on the bill’s date: the garment bands before and after 22 September 2025', async () => {
		const templates = {
			ruleSetEntries: vi.fn(async (_code: string, day?: string) =>
				HSN_RATES.entries.filter((entry) => !day || (entry.from <= day && (!entry.to || day <= entry.to))),
			),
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
		const before = (await gst.hsnRates({ on: '2025-09-21' })).entries;
		const after = (await gst.hsnRates({ on: '2025-09-22' })).entries;
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-HSN-RATES', '2025-09-21');
		const garment = (entries: typeof before) =>
			entries.filter((entry) => entry.code === '62').map((entry) => [entry.ratePercent, entry.hsnRate?.upToINR]);
		expect(garment(before)).toEqual([
			[5, 1_000],
			[12, null],
		]);
		expect(garment(after)).toEqual([
			[5, 2_500],
			[18, null],
		]);
	});

	it('are read by anyone who enters purchases or orders them, or reads the accounts', async () => {
		const hsnRates = vi.fn(async () => ({ entries: [] }));
		const controller = new GstHsnRatesController({ hsnRates } as never);
		expect(await controller.hsnRates({ on: '2026-05-01' })).toEqual({ entries: [] });
		expect(hsnRates).toHaveBeenCalledWith({ on: '2026-05-01' });
		expect(new Reflector().get(PERMISSIONS_KEY, GstHsnRatesController.prototype.hsnRates)).toEqual([
			['purchase.index', 'purchase_order.index', 'accounts.index'],
		]);
	});
});
