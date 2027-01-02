import { Reflector } from '@nestjs/core';
import type { TdsQuote } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { TdsController } from '../src/ledger/tds.controller';
import { TdsService } from '../src/ledger/tds.service';
import { TdsFilingService } from '../src/ledger/tds-filing.service';

/** Accounts › TDS payable: what each route asks of the person, and what the pay pop-ups are told. */

const QUOTE: TdsQuote = {
	applies: true,
	crossed: 'year',
	ratePercent: 1,
	taxedINR: 50_000,
	amountINR: 500,
	noPan: false,
	paidThisYearINR: 120_000,
	paidThisMonthINR: 50_000,
	duty: {
		required: true,
		basis: 'turnover',
		financialYear: '2025-26',
		turnover: { businessINR: 25_000_000, professionINR: 0 },
		limits: [{ code: '194C', limitINR: 10_000_000 }],
	},
};

function setup() {
	const service = {
		quote: vi.fn(async (): Promise<TdsQuote> => QUOTE),
		undoChallan: vi.fn(async () => 'undone'),
		interestRates: vi.fn(async () => 'rates'),
		quarters: vi.fn(async () => 'quarters'),
		sectionsFromUs: vi.fn(async () => 'sections'),
	};
	const filing = { state: vi.fn(async () => 'state'), mark: vi.fn(async () => 'marked') };
	return {
		service,
		filing,
		controller: new TdsController(service as unknown as TdsService, filing as unknown as TdsFilingService),
	};
}
const asks = (route: keyof TdsController) =>
	new Reflector().get<string[]>(PERMISSIONS_KEY, TdsController.prototype[route] as never);

describe('the TDS routes', () => {
	it('tells a person who pays without seeing the books whether TDS is due, never the company’s turnover', async () => {
		const { controller, service } = setup();
		const query = { supplierId: 'sup_1' } as never;
		const reader = { userId: 'adm_1', permissions: ['accounts.index'] } as never;
		const payer = { userId: 'adm_2', permissions: ['purchase.payment'] } as never;
		expect(await controller.quote(query, reader)).toEqual(QUOTE);
		expect(await controller.quote(query, payer)).toEqual({
			...QUOTE,
			duty: { ...QUOTE.duty, turnover: null, limits: [] },
		});
		// A quote that never looked at the turnover has nothing to leave out.
		service.quote.mockResolvedValueOnce({ ...QUOTE, duty: undefined });
		expect(await controller.quote(query, payer)).toEqual({ ...QUOTE, duty: undefined });
		expect(asks('quote')).toEqual([['accounts.index', 'purchase.payment']]);
	});

	it('gives the sections a customer can have deducted under on a day to whoever may record what they paid', async () => {
		const { controller, service } = setup();
		expect(await controller.fromUs({ day: '2026-03-31' })).toBe('sections');
		expect(service.sectionsFromUs).toHaveBeenCalledWith('2026-03-31');
		expect(asks('fromUs')).toEqual([['accounts.index', 'order.payment', 'business.settle']]);
	});

	it('undoes a challan for someone who may enter in the books', async () => {
		const { controller, service } = setup();
		const by = { userId: 'adm_1', permissions: ['accounts.edit'] } as never;
		const body = { reason: 'Wrong CIN' } as never;
		expect(await controller.undoChallan('ch_1', body, by)).toBe('undone');
		expect(service.undoChallan).toHaveBeenCalledWith('ch_1', body, by);
		expect(asks('undoChallan')).toEqual(['accounts.edit']);
	});

	it('shows a quarter’s filing to those who read the accounts, and marks it for someone who may enter in them', async () => {
		const { controller, filing } = setup();
		const by = { userId: 'adm_1', permissions: ['accounts.edit'] } as never;
		const query = { quarter: '2026-Q3', on: '2027-01-25' };
		expect(await controller.filed(query)).toBe('state');
		expect(filing.state).toHaveBeenCalledWith(query);
		const body = { quarter: '2026-Q3', receipt: '123456789012345' } as never;
		expect(await controller.markFiled(body, by)).toBe('marked');
		expect(filing.mark).toHaveBeenCalledWith(body, by);
		expect(asks('filed')).toEqual(['accounts.index']);
		expect(asks('markFiled')).toEqual(['accounts.edit']);
	});

	it('gives the late-interest rates of a day and the return periods to those who read the accounts', async () => {
		const { controller, service } = setup();
		expect(await controller.interestRates({ day: '2026-12-10' })).toBe('rates');
		expect(service.interestRates).toHaveBeenCalledWith('2026-12-10');
		expect(await controller.quarters()).toBe('quarters');
		expect(asks('interestRates')).toEqual(['accounts.index']);
		expect(asks('quarters')).toEqual(['accounts.index']);
	});
});
