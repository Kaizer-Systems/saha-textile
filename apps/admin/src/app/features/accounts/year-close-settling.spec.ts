import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YearCloseGateway } from '@core/accounts/year-close.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { YearClosePage, eventKey, statementBalance } from './year-close-page';

const h = vi.hoisted(() => ({ confirm: true as boolean, asked: vi.fn() }));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askConfirm: async (_modals: unknown, ask: unknown) => {
		h.asked(ask);
		return h.confirm;
	},
}));

/**
 * Close the year (accounts brief T3): the four checks settled on the page itself (a bank, a far count, a warehouse not
 * counted, months paid outside the app), and after the close its reopening by two people and the final mark (C-10).
 */

const YEAR = '2025-26';
const REASON = 'Agreed with the auditor';
const VIEW = {
	year: YEAR,
	checks: [],
	lockHolders: [
		{ userId: 'me', name: 'Test Person' },
		{ userId: 'u2', name: 'Second Person' },
		{ userId: 'u3', name: 'Third Person' },
	],
	reopenRequest: null,
	banks: [
		{ bankAccountId: 'b1', state: 'open' },
		{ bankAccountId: 'b2', state: 'confirmed' },
		{ bankAccountId: 'b3', state: 'reconciled' },
	],
	stock: {
		farCounts: [{ countId: 'c1' }],
		locations: [
			{ locationId: 'loc_1', name: 'Test shop', how: null },
			{ locationId: 'loc_2', name: 'Second shop', how: 'not_counted' },
			{ locationId: 'loc_3', name: 'Third shop', how: 'count' },
		],
	},
	payroll: [
		{ month: '2025-04', state: 'open' },
		{ month: '2025-05', state: 'outside' },
		{ month: '2025-06', state: 'posted' },
	],
};
const down = () => throwError(() => new Error('down')) as never;

async function open(view: unknown = VIEW, permissions = ['accounts.lock'], user: unknown = { id: 'me' }) {
	const step = () => vi.fn((..._args: unknown[]) => of(view) as never);
	const gateway = {
		view: vi.fn(() => (view === null ? down() : of(view)) as never),
		askReopen: step(),
		answerReopen: step(),
		finalise: step(),
		confirmBank: step(),
		acceptCount: step(),
		stockNotCounted: step(),
		payrollOutside: step(),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: YearCloseGateway, useValue: gateway },
			{ provide: CompanyGateway, useValue: { profile: () => of({ booksStartOn: null }) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: {} },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { permissions: () => permissions, administrator: () => true, user: () => user },
			},
			{ provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({ year: YEAR })) } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => 'en',
				},
			},
		],
	});
	TestBed.overrideComponent(YearClosePage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(YearClosePage);
	for (let i = 0; i < 5; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 5));
	}
	return { page: fixture.componentInstance, gateway, notifier };
}

beforeEach(() => {
	h.confirm = true;
	h.asked.mockClear();
});

describe('the words and figures of the page', () => {
	it('name a reopening by the Administrator alone apart from one two people agreed', () => {
		expect([
			eventKey({ kind: 'reopened', alone: true } as never),
			eventKey({ kind: 'reopened', alone: false } as never),
			eventKey({ kind: 'closed', alone: true } as never),
		]).toEqual(['year_close_event_reopened_alone', 'year_close_event_reopened', 'year_close_event_closed']);
	});

	it('read a statement’s balance: owed is negative, and no number is no balance', () => {
		expect([
			statementBalance('1200.50', 'in'),
			statementBalance('1200.50', 'owed'),
			statementBalance('0', 'owed'),
			statementBalance('  ', 'in'),
			statementBalance('x', 'in'),
			statementBalance('-5', 'in'),
		]).toEqual([1200.5, -1200.5, 0, null, null, null]);
	});
});

describe('reopening a closed year (C-10)', () => {
	it('is asked of the others who may lock months, never of the one asking', async () => {
		const { page, gateway, notifier } = await open();
		expect([page.administrator(), page.canLock(), page.otherNames(), page.mine()]).toEqual([
			true,
			true,
			'Second Person, Third Person',
			false,
		]);
		page.reopenReason.set('  A bill came late ');
		expect(await page.askReopen()).toBe(true);
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({ body: 'year_close_reopen_confirm_ask', yes: 'year_close_reopen_ask' }),
		);
		expect(gateway.askReopen).toHaveBeenCalledWith(YEAR, { reason: 'A bill came late' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('year_close_reopen_asked');
		expect(page.reopenReason()).toBe('');
	});

	it('is done alone only when nobody else may lock months; declined or refused, the reason stays', async () => {
		const { page, gateway, notifier } = await open({
			...VIEW,
			lockHolders: [{ userId: 'me', name: 'Test Person' }],
		});
		page.reopenReason.set('A bill came late');
		h.confirm = false;
		expect(await page.askReopen()).toBe(false);
		expect(h.asked).toHaveBeenCalledWith(expect.objectContaining({ body: 'year_close_reopen_confirm_alone' }));
		h.confirm = true;
		gateway.askReopen.mockReturnValueOnce(down());
		expect(await page.askReopen()).toBe(false);
		expect([notifier.showError.mock.calls.length, page.reopenReason()]).toEqual([1, 'A bill came late']);
		expect(await page.askReopen()).toBe(true);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('year_close_reopened');
	});

	it('is approved or refused by someone else, on the request the page shows', async () => {
		const asked = { ...VIEW, reopenRequest: { id: 'rq_1', askedBy: 'u2' } };
		const { page, gateway, notifier } = await open(asked);
		expect([page.mine(), page.answerers()]).toEqual([false, 'Test Person, Third Person']);
		h.confirm = false;
		expect(await page.answerReopen(true)).toBe(false);
		h.confirm = true;
		expect(await page.answerReopen(true)).toBe(true);
		expect(gateway.answerReopen).toHaveBeenLastCalledWith(YEAR, { requestId: 'rq_1', approve: true, reason: '' });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('year_close_reopened');
		page.refuseReason.set(' Not needed ');
		gateway.answerReopen.mockReturnValueOnce(down());
		expect(await page.answerReopen(false)).toBe(false);
		expect(page.refuseReason()).toBe(' Not needed ');
		expect(await page.answerReopen(false)).toBe(true);
		expect(gateway.answerReopen).toHaveBeenLastCalledWith(YEAR, {
			requestId: 'rq_1',
			approve: false,
			reason: 'Not needed',
		});
		expect(page.refuseReason()).toBe('');
		expect((await open({ ...VIEW, reopenRequest: { id: 'rq_1', askedBy: 'me' } })).page.mine()).toBe(true);
	});

	it('has nobody to answer and nothing to answer until the year is read', async () => {
		const { page } = await open(null, [], null);
		expect([page.canLock(), page.others(), page.answerers(), await page.answerReopen(true)]).toEqual([
			false,
			[],
			'',
			false,
		]);
		expect(page.mine()).toBe(false);
		expect([page.banksToSettle(), page.farCounts(), page.uncounted(), page.notCounted()]).toEqual([[], [], [], []]);
		expect([page.payrollOpen(), page.payrollOutside(), page.placeName('loc_1')]).toEqual([
			[],
			[],
			'year_close_every_warehouse',
		]);
	});
});

describe('marking a closed year finalised', () => {
	it('needs what makes it final and its day, and is asked once more since it can’t be taken back', async () => {
		const { page, gateway, notifier } = await open();
		expect(page.basisOptions()).toHaveLength(3);
		expect(await page.finalise()).toBe(false);
		page.pickBasis({ value: 'audited' } as never);
		expect(await page.finalise()).toBe(false);
		page.finalOn.set('2026-09-30');
		h.confirm = false;
		expect(await page.finalise()).toBe(false);
		h.confirm = true;
		expect(await page.finalise()).toBe(true);
		expect(gateway.finalise).toHaveBeenLastCalledWith(YEAR, {
			basis: 'audited',
			on: '2026-09-30',
			reference: null,
		});
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('year_close_final_done');
		page.finalReference.set(' ACK-1 ');
		await page.finalise();
		expect(gateway.finalise).toHaveBeenLastCalledWith(YEAR, expect.objectContaining({ reference: 'ACK-1' }));
		page.pickBasis({ value: 'something' } as never);
		expect(page.finalBasis()).toBeNull();
	});
});

describe('a bank account with no lines to reconcile', () => {
	it('has the balance its statement shows confirmed, in the account or owed, and taken back', async () => {
		const { page, gateway } = await open();
		expect(page.banksToSettle().map((bank) => bank.bankAccountId)).toEqual(['b1', 'b2']);
		expect(await page.confirmBank('b1')).toBe(false);
		page.type('bank:b1', 500);
		expect([page.sideOf('b1'), page.bankBalance('b1')]).toEqual(['in', 500]);
		page.setSide('b1', 'owed');
		gateway.confirmBank.mockReturnValueOnce(down());
		expect(await page.confirmBank('b1')).toBe(false);
		expect(page.textOf('bank:b1')).toBe('500');
		expect(await page.confirmBank('b1')).toBe(true);
		expect(gateway.confirmBank).toHaveBeenLastCalledWith(YEAR, 'b1', { statementBalanceINR: -500 });
		expect(page.textOf('bank:b1')).toBe('');
		page.setSide('b1', 'in');
		expect(page.sideOf('b1')).toBe('in');
		page.type('bank:b1', null);
		expect(page.bankBalance('b1')).toBeNull();
		await page.takeBackBank('b2');
		expect(gateway.confirmBank).toHaveBeenLastCalledWith(YEAR, 'b2', { statementBalanceINR: null });
	});
});

describe('the year-end count of stock', () => {
	it('made far from the year’s end is accepted with a reason of ten letters, or not', async () => {
		const { page, gateway } = await open();
		expect([page.farCounts().length, page.daysAway(-12), page.placeName('loc_2')]).toEqual([1, 12, 'Second shop']);
		page.type('count:c1', 'short');
		expect(await page.acceptCount('c1')).toBe(false);
		page.type('count:c1', ` ${REASON} `);
		gateway.acceptCount.mockReturnValueOnce(down());
		expect(await page.acceptCount('c1')).toBe(false);
		expect(await page.acceptCount('c1')).toBe(true);
		expect(gateway.acceptCount).toHaveBeenLastCalledWith(YEAR, 'c1', { reason: REASON });
		expect(page.textOf('count:c1')).toBe('');
		await page.withdrawCount('c1');
		expect(gateway.acceptCount).toHaveBeenLastCalledWith(YEAR, 'c1', { reason: null });
	});

	it('not made at a warehouse carries the Administrator’s note', async () => {
		const { page, gateway } = await open();
		expect([page.uncounted().map((l) => l.locationId), page.notCounted().map((l) => l.locationId)]).toEqual([
			['loc_1'],
			['loc_2'],
		]);
		expect(await page.noteNotCounted('loc_1')).toBe(false);
		page.type('place:loc_1', REASON);
		gateway.stockNotCounted.mockReturnValueOnce(down());
		expect(await page.noteNotCounted('loc_1')).toBe(false);
		expect(await page.noteNotCounted('loc_1')).toBe(true);
		expect(gateway.stockNotCounted).toHaveBeenLastCalledWith(YEAR, { locationId: 'loc_1', reason: REASON });
		expect(page.textOf('place:loc_1')).toBe('');
	});

	it('has a warehouse’s note taken back, and one written for all of them only after asking', async () => {
		const { page, gateway, notifier } = await open();
		gateway.stockNotCounted.mockReturnValueOnce(down());
		expect(await page.takeBackNotCounted('loc_2')).toBe(false);
		gateway.stockNotCounted.mockReturnValueOnce(of({ ...VIEW, stock: null }) as never);
		expect(await page.takeBackNotCounted('loc_2')).toBe(true);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('year_close_saved');
		expect(h.asked).not.toHaveBeenCalled();
		// The server's answer still names the warehouse: the note for every warehouse stands behind its own.
		h.confirm = false;
		expect(await page.takeBackNotCounted('loc_2')).toBe(false);
		expect(gateway.stockNotCounted).toHaveBeenLastCalledWith(YEAR, { locationId: 'loc_2', reason: null });
		h.confirm = true;
		expect(await page.takeBackNotCounted('loc_2')).toBe(true);
		expect(gateway.stockNotCounted).toHaveBeenLastCalledWith(YEAR, { locationId: null, reason: null });
	});
});

describe('months the staff were paid outside the app', () => {
	it('are picked from the months with no payroll posted, marked with a reason, and taken back', async () => {
		const { page, gateway } = await open();
		expect(page.monthOptions()).toEqual([{ value: '2025-04', label: 'April 2025' }]);
		expect([page.payrollOutside().map((p) => p.month), page.monthWords('2025-05')]).toEqual([
			['2025-05'],
			'May 2025',
		]);
		page.pickMonths({ value: undefined } as never);
		page.type('payroll', REASON);
		expect(await page.markOutside()).toBe(false);
		page.pickMonths({ value: ['2025-04'] } as never);
		page.type('payroll', 'short');
		expect(await page.markOutside()).toBe(false);
		page.type('payroll', REASON);
		gateway.payrollOutside.mockReturnValueOnce(down());
		expect(await page.markOutside()).toBe(false);
		expect(page.outsideMonths()).toEqual(['2025-04']);
		expect(await page.markOutside()).toBe(true);
		expect(gateway.payrollOutside).toHaveBeenLastCalledWith(YEAR, { months: ['2025-04'], reason: REASON });
		expect([page.outsideMonths(), page.textOf('payroll')]).toEqual([[], '']);
		await page.takeBackOutside('2025-05');
		expect(gateway.payrollOutside).toHaveBeenLastCalledWith(YEAR, { months: ['2025-05'], reason: null });
	});
});
