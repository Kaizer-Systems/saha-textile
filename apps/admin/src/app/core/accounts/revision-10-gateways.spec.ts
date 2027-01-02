import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';

import { PaymentMethodsGateway } from './payment-methods.gateway';
import { SelfInvoicesGateway } from './self-invoices.gateway';
import { SETTLEMENT_KEYS, SettlementsGateway } from './settlements.gateway';
import { TDS_KEYS, TdsGateway } from './tds.gateway';

/**
 * Brief 26 revision 10 (H3–H9): the calls behind advances and prepaid recharges, suppliers' credit notes, files kept
 * with a document, TDS customers deduct, providers' fee invoices and who sends them.
 */

function setup() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	return { http: TestBed.inject(HttpTestingController) };
}

/** Each call goes once, to its path with its method and body, and gives back what the server answered. */
async function expectCalls(
	http: HttpTestingController,
	calls: [Observable<unknown>, 'GET' | 'POST', string, unknown?][],
): Promise<void> {
	for (const [call, method, path, body] of calls) {
		const done = firstValueFrom(call);
		const req = http.expectOne((r) => r.method === method && r.urlWithParams.endsWith(path));
		if (body !== undefined) expect(req.request.body).toEqual(body);
		req.flush({ ok: true });
		await expect(done).resolves.toEqual({ ok: true });
	}
	http.verify();
}

describe('the gateways of revision 10', () => {
	it('saves a bill quietly: each page says why the API refused it in its own words', () => {
		const { http } = setup();
		const bills = TestBed.inject(ExpenseBillsGateway);
		const tds = TestBed.inject(TdsGateway);
		const settlements = TestBed.inject(SettlementsGateway);
		const writes: Observable<unknown>[] = [
			settlements.saveFeeInvoice({} as never),
			settlements.matchFeeInvoice('fi_1'),
			tds.markIn26as('tr_1', { in26as: true } as never),
			tds.importStatement({ fileName: 'a.txt', content: 'x' }),
			bills.create({} as never),
			bills.update('eb_1', {} as never, 3),
			bills.post('eb_1'),
			bills.pay('eb_1', {} as never),
			bills.cancel('eb_1', 'Typed twice'),
			bills.attach('eb_1', { attachments: [], version: 1 }),
			bills.creditNote('eb_1', {} as never),
			bills.setOff('eb_1', {} as never),
			bills.payAdvance('sup_1', {} as never),
			bills.useUp('sup_1', {} as never),
		];
		for (const write of writes) write.subscribe();
		const sent = http.match(() => true);
		expect(sent).toHaveLength(writes.length);
		for (const req of sent) expect(req.request.context.get(QUIET_ERRORS)).toBe(true);
	});

	it('keeps an expense bill’s files, credit notes, set-offs and a supplier’s advances and recharges (H3, H4, H6)', async () => {
		const { http } = setup();
		const bills = TestBed.inject(ExpenseBillsGateway);
		await expectCalls(http, [
			[bills.attachments('eb 1'), 'GET', '/admin/expense-bills/eb%201/attachments'],
			[
				bills.attach('eb_1', { attachments: [], version: 2 }),
				'POST',
				'/eb_1/attachments',
				{ attachments: [], version: 2 },
			],
			[bills.creditNote('eb_1', { number: 'CN-1' } as never), 'POST', '/eb_1/credit-notes', { number: 'CN-1' }],
			[bills.setOff('eb_1', { amountINR: 10 } as never), 'POST', '/eb_1/set-off', { amountINR: 10 }],
			[bills.prepayments('sup 1'), 'GET', '/admin/suppliers/sup%201/prepayments'],
			[
				bills.payAdvance('sup_1', { amountINR: 5 } as never),
				'POST',
				'/admin/suppliers/sup_1/advances',
				{ amountINR: 5 },
			],
			[
				bills.useUp('sup_1', { amountINR: 3 } as never),
				'POST',
				'/admin/suppliers/sup_1/prepaid-use',
				{ amountINR: 3 },
			],
		]);
	});

	it('keeps a self-invoice’s files (H6) and a provider’s fee invoice sender (H9)', async () => {
		const { http } = setup();
		const selfInvoices = TestBed.inject(SelfInvoicesGateway);
		const methods = TestBed.inject(PaymentMethodsGateway);
		await expectCalls(http, [
			[selfInvoices.attachments('si 1'), 'GET', '/si%201/attachments'],
			[
				selfInvoices.attach('si_1', { attachments: [], version: 1 }),
				'POST',
				'/si_1/attachments',
				{ attachments: [], version: 1 },
			],
			[
				methods.setFees('pm 1', { feeInvoicesFrom: null } as never),
				'POST',
				'/admin/payment-methods/pm%201/fees',
				{ feeInvoicesFrom: null },
			],
		]);
	});

	it('reads where a quarter’s TDS return stands, on a day or today, and marks it filed', async () => {
		const { http } = setup();
		const tds = TestBed.inject(TdsGateway);
		expect(TDS_KEYS.filing('2026-Q3')).toEqual(['tds', 'filing', '2026-Q3', '']);
		expect(TDS_KEYS.filing('2026-Q3', '2027-01-25')).toEqual(['tds', 'filing', '2026-Q3', '2027-01-25']);
		await expectCalls(http, [
			[tds.filing('2026-Q3'), 'GET', '/filings?quarter=2026-Q3'],
			[tds.filing('2026-Q3', '2027-01-25'), 'GET', '/filings?quarter=2026-Q3&on=2027-01-25'],
			[tds.markFiled({ quarter: '2026-Q3' } as never), 'POST', '/filings', { quarter: '2026-Q3' }],
		]);
	});

	it('lists TDS customers deducted and ticks it in 26AS (H7)', async () => {
		const { http } = setup();
		const tds = TestBed.inject(TdsGateway);
		expect(TDS_KEYS.receivable('2026-Q3')).toEqual(['tds', 'receivable', '2026-Q3']);
		await expectCalls(http, [
			[tds.receivables('2026-10-01', '2026-12-31'), 'GET', '/receivable?from=2026-10-01&to=2026-12-31'],
			[tds.markIn26as('tr 1', { in26as: true } as never), 'POST', '/receivable/tr%201/26as', { in26as: true }],
			[
				tds.importStatement({ fileName: '26as.txt', content: '^PART-I^' }),
				'POST',
				'/receivable/import',
				{ fileName: '26as.txt', content: '^PART-I^' },
			],
		]);
	});

	it('reads the sections a customer can have deducted under by the receipt’s day (H7)', async () => {
		const { http } = setup();
		const tds = TestBed.inject(TdsGateway);
		expect(TDS_KEYS.fromUs('2026-04-01')).toEqual(['tds', 'from-us', '2026-04-01']);
		await expectCalls(http, [[tds.fromUs('2026-04-01'), 'GET', '/admin/accounts/tds/from-us?day=2026-04-01']]);
	});

	it('lists, books, saves and matches providers’ monthly fee invoices (H8)', async () => {
		const { http } = setup();
		const settlements = TestBed.inject(SettlementsGateway);
		expect(SETTLEMENT_KEYS.fees('2026-11')).toEqual(['settlements', 'fee-invoices', '2026-11']);
		await expectCalls(http, [
			[settlements.feeInvoices('2026-11'), 'GET', '/admin/accounts/fee-invoices?month=2026-11'],
			[settlements.feeInvoices(''), 'GET', '/admin/accounts/fee-invoices'],
			[
				settlements.feeBooked('pm_pine', '2026-11'),
				'GET',
				'/fee-invoices/booked?methodRowId=pm_pine&month=2026-11',
			],
			[
				settlements.saveFeeInvoice({ number: 'PL/11' } as never),
				'POST',
				'/admin/accounts/fee-invoices',
				{ number: 'PL/11' },
			],
			[settlements.matchFeeInvoice('fi 1'), 'POST', '/fee-invoices/fi%201/match', {}],
		]);
	});
});
