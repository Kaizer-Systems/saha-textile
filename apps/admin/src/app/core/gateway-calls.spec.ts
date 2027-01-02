import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { BanksGateway } from '@core/accounts/banks.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { TdsGateway } from '@core/accounts/tds.gateway';
import { YearCloseGateway } from '@core/accounts/year-close.gateway';
import { HttpAdminRolesGateway } from '@core/admin-roles/http-admin-roles.gateway';
import { HttpAdminUsersGateway } from '@core/admin-users/http-admin-users.gateway';
import { ADMIN_INVITE_ROUTES } from '@core/auth/http-auth.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import {
	COMMISSION_KEYS,
	CommissionGateway,
	commissionProblemKey,
	commissionProblemText,
} from '@core/commission/commission.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { CounterGateway } from '@core/counter/counter.gateway';
import { EDocsGateway } from '@core/edocs/edocs.gateway';
import { LOCATION_KEYS } from '@core/locations/locations.gateway';
import { NumberingGateway, numberingProblem } from '@core/orders/numbering.gateway';
import { PaperBooksGateway } from '@core/orders/paper-books.gateway';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';
import { ProductTagService } from '@data-access/services/product-tag.service';

/** Each call a screen makes: its method, its address with every id escaped, and the body it sends. */

type Call = [
	label: string,
	call: (gateway: never) => Observable<unknown>,
	method: string,
	path: string,
	body?: unknown,
];

const ID = 'a/1';
const table = <T>(gateway: Type<T>, ...calls: [string, (g: T) => Observable<unknown>, string, string, unknown?][]) =>
	[gateway, calls as unknown as Call[]] as const;

const write = { reason: 'typed twice', version: 2 } as never;
/** The copy a form was filled from, and a change saved over it. */
const SEEN = '2026-12-30T06:00:00.000Z';
const OVER_IT = { reason: 'typed twice', version: 2, expectedUpdatedAt: SEEN };

const TABLES = [
	table(
		AssetsGateway,
		['what a disposal comes to', (g) => g.disposalFigures(ID, write), 'POST', '/a%2F1/dispose/preview', write],
		['its hand journal', (g) => g.disposalJournalled(ID, write), 'POST', '/a%2F1/dispose/journalled', write],
		['a disposal undone', (g) => g.undoDisposal(ID, write), 'POST', '/a%2F1/dispose/undo', write],
		['a sold asset taken back', (g) => g.saleCreditNote(ID, write), 'POST', '/a%2F1/dispose/credit-note', write],
		['an asset entered by mistake', (g) => g.correct(ID, write), 'POST', '/a%2F1/correct', write],
		['the method check', (g) => g.methodCheck(), 'GET', '/method-check'],
		['a missed day answered', (g) => g.answerMissedDay(ID, write), 'POST', '/recurring/a%2F1/missed', write],
	),
	table(BanksGateway, ['the accounts to choose from', (g) => g.choices(), 'GET', '']),
	table(
		GstReturnsGateway,
		['a return filed outside', (g) => g.filedOutside(write), 'POST', '/filed-outside', write],
		['the grounds of a month', (g) => g.grounds('2026-11'), 'GET', '/reversal-grounds?month=2026-11'],
		[
			'the credit claimed on a bill',
			(g) => g.claimedOn('expense-bill', ID),
			'GET',
			'/admin/accounts/gst/bill-credit/expense-bill/a%2F1',
		],
		['its postings undone', (g) => g.undoPostings(ID, write), 'POST', '/a%2F1/postings/undo', write],
		['GST’s years', (g) => g.years(), 'GET', '/admin/accounts/gst/annual/years'],
	),
	table(LedgerGateway, [
		'a filing taken back',
		(g) => g.takeBackFiling(write),
		'POST',
		'/gst-filings/take-back',
		write,
	]),
	table(
		ReportsGateway,
		['what is due soon', (g) => g.statutoryDues(30), 'GET', '/admin/accounts/statutory-dues?within=30'],
		['the quantities traded', (g) => g.form3cdQuantities('2026-27'), 'GET', '/form-3cd-quantities?year=2026-27'],
		['cash over the limit', (g) => g.cashPaidOverLimit('2026-27'), 'GET', '/cash-paid-over-limit?year=2026-27'],
		['small suppliers', (g) => g.smallSupplierDues('2026-27'), 'GET', '/small-supplier-dues?year=2026-27'],
	),
	table(EDocsGateway, [
		'e-way bills ending soon',
		(g) => g.eWayBillsEnding(),
		'GET',
		'/admin/edocs/e-way-bills/ending',
	]),
	table(
		SelfInvoicesGateway,
		[
			'the form at a location',
			(g) => g.form('2026-11-02', 'loc_1'),
			'GET',
			'/form?receivedOn=2026-11-02&locationId=loc_1',
		],
		['the form', (g) => g.form('2026-11-02'), 'GET', '/form?receivedOn=2026-11-02'],
		['issued', (g) => g.issue('si_1', 2), 'POST', '/si_1/issue', { version: 2 }],
		[
			'a new one made and issued',
			(g) => g.createIssued({ taxableINR: 9 } as never),
			'POST',
			'/issue',
			{ taxableINR: 9 },
		],
		[
			'a second one of the month issued',
			(g) => g.issue('si_1', 2, 'a second shop'),
			'POST',
			'/si_1/issue',
			{ version: 2, sameMonthReason: 'a second shop' },
		],
	),
	table(
		SettlementsGateway,
		['a payout undone', (g) => g.undo(ID, 'twice'), 'POST', '/a%2F1/undo', { reason: 'twice' }],
		[
			'a fee invoice unmatched',
			(g) => g.unmatchFeeInvoice(ID, 'wrong month'),
			'POST',
			'/admin/accounts/fee-invoices/a%2F1/unmatch',
			{ reason: 'wrong month' },
		],
	),
	table(
		TdsGateway,
		['the interest rates of a day', (g) => g.interestRates('2026-11-07'), 'GET', '/interest-rates?day=2026-11-07'],
		['a challan undone', (g) => g.undoChallan(ID, 'twice'), 'POST', '/challans/a%2F1/undo', { reason: 'twice' }],
		['the return periods', (g) => g.quarters(), 'GET', '/quarters'],
	),
	table(
		YearCloseGateway,
		['a bank confirmed', (g) => g.confirmBank('2025-26', 'b1', write), 'POST', '/2025-26/banks/b1', write],
		[
			'a count accepted',
			(g) => g.acceptCount('2025-26', 'c1', write),
			'POST',
			'/2025-26/stock-counts/c1/accept',
			write,
		],
		['stock not counted', (g) => g.stockNotCounted('2025-26', write), 'POST', '/2025-26/stock-not-counted', write],
		['staff paid outside', (g) => g.payrollOutside('2025-26', write), 'POST', '/2025-26/payroll-outside', write],
		['asked to reopen', (g) => g.askReopen('2025-26', write), 'POST', '/2025-26/reopen', write],
		['the request answered', (g) => g.answerReopen('2025-26', write), 'POST', '/2025-26/reopen/answer', write],
		['finalised', (g) => g.finalise('2025-26', write), 'POST', '/2025-26/finalise', write],
	),
	table(HttpAdminRolesGateway, [
		'who would still see an item without a tick',
		(g) => g.seeKept('role_1', ['order.index', 'order.edit']),
		'GET',
		'/admin/roles/role_1/see-kept?without=order.index,order.edit',
	]),
	table(CashGateway, [
		'the answers of cash over the limit',
		(g) => g.overLimitChoices({ day: '2026-11-02' } as never),
		'GET',
		'/over-limit?day=2026-11-02',
	]),
	table(
		CounterGateway,
		['a shop’s staff', (g) => g.salesmen('loc_1', ''), 'GET', '/salesmen?locationId=loc_1'],
		['a shop’s staff by name', (g) => g.salesmen('loc_1', 'ra'), 'GET', '/salesmen?locationId=loc_1&q=ra'],
		['whether commission is on', (g) => g.commission('loc_1'), 'GET', '/commission?locationId=loc_1'],
		['a leaf of a paper book', (g) => g.leaf(write), 'POST', '/quote', write],
	),
	table(
		TransfersGateway,
		['paid by the carrier', (g) => g.claimPaid(ID, write), 'POST', '/a%2F1/claim/paid', write],
		['written off', (g) => g.claimWriteOff(ID, write), 'POST', '/a%2F1/claim/write-off', write],
		['a step undone', (g) => g.claimUndo(ID, 'e/1', write), 'POST', '/a%2F1/claim/e%2F1/undo', write],
	),
	table(
		NumberingGateway,
		['the settings', (g) => g.view(), 'GET', '/admin/order-settings/numbering'],
		['saved', (g) => g.save(write), 'POST', '/admin/order-settings/numbering', write],
		['a number tried', (g) => g.preview(write), 'POST', '/numbering/preview', write],
		['an opening number', (g) => g.setOpeningNumber(write), 'POST', '/numbering/opening-number', write],
		['opening numbers confirmed', (g) => g.confirmOpening(write), 'POST', '/numbering/opening-confirmed', write],
	),
	table(
		PaperBooksGateway,
		['the books', (g) => g.list(), 'GET', '/admin/paper-books'],
		['one added', (g) => g.save(null, write), 'POST', '/admin/paper-books', write],
		['one changed', (g) => g.save(ID, write), 'POST', '/admin/paper-books/a%2F1', write],
		[
			'its leaves',
			(g) => g.leaves(ID, { tab: 'missing', page: 2, pageSize: 20 }),
			'GET',
			'/paper-books/a%2F1/leaves?tab=missing&page=2&pageSize=20',
		],
		['a leaf cancelled', (g) => g.cancel(ID, 42, write), 'POST', '/a%2F1/leaves/42/cancel', write],
	),
	table(
		ShippingGateway,
		['an exception made', (g) => g.saveException(null, write, null), 'POST', '/shipping/exceptions', write],
		['an exception changed', (g) => g.saveException(ID, write, SEEN), 'POST', '/exceptions/a%2F1', OVER_IT],
	),
	table(
		CommissionGateway,
		['the rule sets', (g) => g.ruleSets(), 'GET', '/admin/commission/rule-sets'],
		['one', (g) => g.ruleSet(ID), 'GET', '/rule-sets/a%2F1'],
		['made', (g) => g.create(write), 'POST', '/admin/commission/rule-sets', write],
		['saved', (g) => g.save(ID, write), 'PUT', '/rule-sets/a%2F1', write],
		['made live', (g) => g.activate(ID, write), 'POST', '/rule-sets/a%2F1/activate', write],
		['removed at a version', (g) => g.remove(ID, 3), 'DELETE', '/rule-sets/a%2F1?revision=3'],
		['tried', (g) => g.tryIt(write), 'POST', '/admin/commission/try', write],
		['where it applies', (g) => g.where(), 'GET', '/admin/commission/where'],
		['switched', (g) => g.setSwitch(write), 'PUT', '/admin/commission/switch', write],
		['the shops', (g) => g.saveShops(write), 'PUT', '/admin/commission/shops', write],
		['an exception made', (g) => g.saveException(null, write, null), 'POST', '/commission/exceptions', write],
		['an exception changed', (g) => g.saveException(ID, write, SEEN), 'PUT', '/exceptions/a%2F1', OVER_IT],
		['an exception removed', (g) => g.removeException(ID), 'DELETE', '/exceptions/a%2F1'],
		['a month', (g) => g.month('2026-11'), 'GET', '/admin/payroll/commission?month=2026-11'],
		['a statement', (g) => g.statement(ID, '2026-11'), 'GET', '/commission/a%2F1?month=2026-11'],
		['one’s own', (g) => g.mine('2026-11'), 'GET', '/commission/mine?month=2026-11'],
		['the month’s PDF', (g) => g.statementsPdf('2026-11'), 'GET', '/commission/statements.pdf?month=2026-11'],
		['a person’s PDF', (g) => g.statementPdf(ID, '2026-11'), 'GET', '/a%2F1/statement.pdf?month=2026-11'],
		['one’s own PDF', (g) => g.statementPdf(null, '2026-11'), 'GET', '/mine/statement.pdf?month=2026-11'],
		['an order’s salesman', (g) => g.changeSalesman(ID, write), 'PATCH', '/admin/orders/a%2F1/salesman', write],
	),
	table(
		ProductTagService,
		['the list', (g) => g.list({ search: 'puja', page: undefined }), 'GET', '/admin/catalog/tags?search=puja'],
		['the choices', (g) => g.options(), 'GET', '/admin/catalog/tags/options'],
		['one', (g) => g.get(ID), 'GET', '/admin/catalog/tags/a%2F1'],
		['made', (g) => g.save(null, write), 'POST', '/admin/catalog/tags', write],
		['changed', (g) => g.save(ID, write), 'POST', '/admin/catalog/tags/a%2F1', write],
		['removed', (g) => g.remove(ID), 'DELETE', '/admin/catalog/tags/a%2F1'],
	),
	table(
		HttpAdminUsersGateway,
		[
			'the people a filter finds',
			(g) => g.people({ q: 'ra', page: 2, roleId: '' } as never),
			'GET',
			'/admin/users?q=ra&page=2',
		],
		['a person', (g) => g.person('u1'), 'GET', '/admin/users/u1/authority'],
		['a role given', (g) => g.setRole('u1', 'r1'), 'PUT', '/admin/users/u1/role', { roleId: 'r1' }],
		['extras given', (g) => g.giveExtras('u1', ['a.b']), 'POST', '/admin/users/u1/extras', { codes: ['a.b'] }],
		['an extra taken away', (g) => g.takeExtraAway('u1', 'a.b/c'), 'DELETE', '/admin/users/u1/extras/a.b%2Fc'],
		[
			'a name',
			(g) => g.setName('u1', { firstName: 'Test', surname: 'Person' }),
			'PATCH',
			'/admin/users/u1/name',
			{ firstName: 'Test', surname: 'Person' },
		],
		['switched off', (g) => g.switchPerson('u1', 'disabled'), 'PATCH', '/users/u1/status', { status: 'disabled' }],
		['what may be given', (g) => g.givable(), 'GET', '/admin/users/givable'],
		['invited', (g) => g.invite(write), 'POST', '/admin/invites', write],
		['invited again', (g) => g.resendInvite(ID), 'POST', '/admin/invites/a%2F1/resend', {}],
		['an invitation withdrawn', (g) => g.withdrawInvite(ID), 'DELETE', '/admin/invites/a%2F1'],
	),
];

function setUp() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	return TestBed.inject(HttpTestingController);
}

describe.each(TABLES)('%o', (token, calls) => {
	it.each(calls)('%s', (_label, call, method, path, body) => {
		const http = setUp();
		const said: unknown[] = [];
		call(TestBed.inject(token as Type<never>)).subscribe((answer) => said.push(answer));
		const request = http.expectOne((asked) => asked.method === method);
		expect(request.request.urlWithParams.startsWith(runtimeConfig.apiUrl)).toBe(true);
		expect(request.request.urlWithParams.endsWith(path)).toBe(true);
		expect(request.request.body ?? null).toEqual(body ?? null);
		const answer = request.request.responseType === 'blob' ? new Blob(['%PDF']) : { items: [] };
		request.flush(answer);
		expect(said).toEqual([answer]);
		http.verify();
	});
});

describe('the people gateway’s lists', () => {
	it.each(['roles', 'invites'] as const)('answers %s as a list, an empty one when the server sends none', (name) => {
		const http = setUp();
		const gateway = TestBed.inject(HttpAdminUsersGateway);
		const said: unknown[] = [];
		for (const body of [{ items: [{ id: 'one' }] }, {}]) {
			(gateway[name]() as Observable<unknown>).subscribe((list) => said.push(list));
			http.expectOne((asked) => asked.url.endsWith(`/admin/${name}`)).flush(body);
		}
		expect(said).toEqual([[{ id: 'one' }], []]);
	});

	it('names an invitation’s own addresses with its id escaped', () => {
		expect(ADMIN_INVITE_ROUTES.invite('a/1')).toBe(`${ADMIN_INVITE_ROUTES.invites}/a%2F1`);
		expect(ADMIN_INVITE_ROUTES.inviteResend('a/1')).toBe(`${ADMIN_INVITE_ROUTES.invites}/a%2F1/resend`);
	});
});

describe('the keys answers are kept under', () => {
	it('are one per question', () => {
		const query = { from: '2026-04-01' } as never;
		const keys = [
			REPORT_KEYS.statutoryDues(30),
			REPORT_KEYS.form3cd('2026-27'),
			REPORT_KEYS.cashPaidOverLimit('2026-27'),
			REPORT_KEYS.smallSupplierDues('2026-27'),
			LOCATION_KEYS.page('loc_1'),
			LOCATION_KEYS.stock('loc_1', query),
			COMMISSION_KEYS.ruleSet('a'),
			COMMISSION_KEYS.month('2026-11'),
			COMMISSION_KEYS.mine('2026-11'),
			COMMISSION_KEYS.statement('e1', '2026-11'),
		].map((key) => JSON.stringify(key));
		expect(new Set(keys).size).toBe(keys.length);
	});
});

const refused = (body: unknown, status = 409) => new HttpErrorResponse({ status, error: body });

describe('a refusal in words', () => {
	it('of the numbering settings: its own code with its figures, else the general words', () => {
		const issue = (one: object) => refused({ error: { message: 'x', issues: [one] } });
		expect(numberingProblem(issue({ code: 'too_long_for_gst', params: { max: 16 } }))).toEqual({
			key: 'doc_numbering_err_too_long_for_gst',
			params: { max: 16 },
		});
		// A refused field sends its code as the message, and some answers come without the outer wrapping.
		expect(numberingProblem(refused({ issues: [{ message: 'prefix_shape' }] }))).toEqual({
			key: 'doc_numbering_err_prefix_shape',
			params: {},
		});
		const general = { key: 'doc_numbering_err_general', params: {} };
		for (const error of [
			issue({ code: 'something_new' }),
			issue({ code: 7 }),
			refused({ error: { issues: [] } }),
			refused({ error: { message: 'x' } }),
			refused('down'),
			null,
		])
			expect(numberingProblem(error)).toEqual(general);
	});

	it('of commission: by its code, by its message, and in the general words for one nobody listed', () => {
		const transloco = { translate: (key: string) => key };
		const code = refused({ error: { message: 'x', issues: [{ code: 'premade_locked' }] } });
		expect(commissionProblemKey(code)).toBe('ship_err_premade_locked');
		expect(commissionProblemText(refused({ error: { message: 'order_salesman_same' } }), transloco)).toBe(
			'scm_err_order_salesman_same',
		);
		expect(commissionProblemKey(refused({ error: { message: 'unheard_of' } }))).toBeNull();
		expect(commissionProblemText(refused({ error: { message: 'unheard_of' } }), transloco)).toBe(
			'ship_err_general',
		);
	});

	it('of a line of a transfer: the sender hasn’t enough of it, by its SKU', () => {
		expect(transferProblemKey('transfer_not_enough_stock:SKU-1')).toEqual({
			key: 'tr_problem_transfer_not_enough_stock',
			params: { sku: 'SKU-1' },
		});
	});
});
