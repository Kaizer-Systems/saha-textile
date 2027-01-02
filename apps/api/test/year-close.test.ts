import { Reflector } from '@nestjs/core';
import { BOOK_PARTS } from '@saha-textile/contracts';
import type { YearCloseRecord } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { PersistenceModule } from '../src/infra/persistence.module';
import { YEAR_CLOSE_REPOSITORY } from '../src/infra/tokens';
import { LedgerModule } from '../src/ledger/ledger.module';
import { YearCloseController, YearCloseService } from '../src/ledger/year-close';
import {
	ALL_RUNS,
	BALANCES,
	CHART,
	SETTLED,
	WANTED,
	YEAR,
	at,
	build,
	ca,
	now,
	record,
	refusal,
	stateOf,
	terms,
	type Options,
} from './year-close-harness';

/** Closing a financial year (accounts brief T3): the ten checks, the closing entries, and the year locked. */

describe('the year’s checks (T3)', () => {
	it('starts from a blank record, so accruals wait and suspense left over is a warning', async () => {
		const view = await build({ saved: null }).service.view(YEAR);
		expect(view).toMatchObject({
			year: YEAR,
			from: '2026-04-01',
			to: '2027-03-31',
			closingVoucherId: null,
			profitPaise: null,
			suspenseNote: null,
			accrualsConfirmedAt: null,
			closedAt: null,
			closedBy: null,
			canPostClosing: false,
			canClose: false,
		});
		// Suspense: everything under Suspense (its inner group too) and the clearing ledgers, whatever the sign.
		expect(view.checks.find((c) => c.key === 'suspense')).toMatchObject({ state: 'warning', amountPaise: 1_000 });
		expect(view.checks.find((c) => c.key === 'accruals')).toMatchObject({ state: 'attention', count: 1 });
	});

	it('counts what waits in each gateway’s own clearing and in a payment method’s own too (A-10)', async () => {
		const clearing = (id: string, role: string) => ({ id, groupId: 'g_ca', roles: [role] });
		const view = await build({
			chart: {
				...CHART,
				ledgers: [
					...CHART.ledgers,
					clearing('led_ccavenue', 'gateway_clearing_ccavenue'),
					clearing('led_razorpay', 'gateway_clearing_razorpay'),
					clearing('led_paypal', 'gateway_clearing_paypal'),
					clearing('led_machine', 'payment_method_clearing'),
				],
			},
			balances: {
				...BALANCES,
				'2027-03-31|': { led_ccavenue: 10_000, led_razorpay: -2_000, led_paypal: 300, led_machine: 40 },
			},
		}).service.view(YEAR);
		expect(view.checks.find((c) => c.key === 'suspense')).toMatchObject({ amountPaise: 12_340 });
	});

	it('lets the closing entries go once everything else is done, and the close only once they are posted', async () => {
		const view = await build().service.view(YEAR);
		expect(view.checks.map((c) => [c.key, c.state])).toEqual([
			['cash', 'ok'],
			['banks', 'ok'],
			['stock_count', 'ok'],
			['transfers', 'ok'],
			['depreciation', 'ok'],
			['payroll', 'ok'],
			['gst', 'not_in_use'],
			['suspense', 'ok'],
			['accruals', 'ok'],
			['closing', 'attention'],
		]);
		expect([view.done, view.canPostClosing, view.canClose]).toEqual([9, true, false]);
	});

	it('refuses books without a Profit and loss account', async () => {
		await expect(
			build({ chart: { ...CHART, ledgers: CHART.ledgers.filter((l) => l.id !== 'led_pl') } }).service.view(YEAR),
		).rejects.toMatchObject(refusal('books_not_set_up'));
	});

	it('counts a bank reconciled only when its statements reach the year’s end and every line is accepted', async () => {
		const { service, statements } = build({
			banks: [{ id: 'bank_1' }, { id: 'bank_short' }, { id: 'bank_none' }, { id: 'bank_open' }],
			summary: {
				bank_1: { lastDate: '2027-03-31' },
				bank_short: { lastDate: '2027-03-15' },
				bank_open: { lastDate: '2027-04-02' },
			},
			bankLines: { bank_open: [{ status: 'accepted' }, { status: 'suggested' }] },
		});
		expect(await stateOf(service, 'banks')).toMatchObject({ state: 'attention', count: 1, of: 4 });
		expect(statements.inPeriod.mock.calls.map(([id]) => id)).toEqual(['bank_1', 'bank_open']);
		expect(await stateOf(build({ banks: [] }).service, 'banks')).toMatchObject({ state: 'not_in_use' });
	});

	it('reads each warehouse’s year-end stock from the year-end stock service, none where no warehouse keeps stock (A-27)', async () => {
		const { service, yearEndStock } = build({ stock: { stock: null, posted: 1, open: 2, unsettled: 1 } });
		expect(await stateOf(service, 'stock_count')).toMatchObject({ state: 'attention', count: 3, of: 1 });
		expect(yearEndStock.evaluate).toHaveBeenCalledWith(
			expect.objectContaining({ from: '2026-04-01', to: '2027-03-31' }),
			[{ id: 'loc_bar', name: 'Bar' }],
			expect.objectContaining({ year: YEAR }),
		);
		const none = build({
			locations: [
				{ id: 'loc_bar', name: 'Bar', active: true, warehouse: false, createdAt: '2026-01-01T00:00:00.000Z' },
			],
		});
		expect(await stateOf(none.service, 'stock_count')).toMatchObject({ state: 'not_in_use' });
		expect(none.yearEndStock.evaluate).not.toHaveBeenCalled();
		expect((await none.service.view(YEAR)).stock).toBeNull();
	});

	it('counts cash sheets, transfers, assets still to depreciate and March’s payroll', async () => {
		const asset = (over: Record<string, unknown> = {}) => ({
			putToUseOn: '2026-05-01',
			disposedOn: null,
			depreciatedThrough: '2027-02',
			accumulatedPaise: 100_000,
			costINR: 120_000,
			residualINR: 0,
			...over,
		});
		const { service } = build({
			cashOpen: 2,
			moving: 1,
			assets: [
				asset(),
				asset({ depreciatedThrough: null, disposedOn: '2027-03-10' }),
				asset({ depreciatedThrough: '2027-03' }),
				asset({ putToUseOn: '2027-04-02' }),
				asset({ disposedOn: '2027-02-20' }),
				asset({ accumulatedPaise: 12_000_000 }),
			],
			runs: ALL_RUNS.filter((r) => r.month !== '2027-03'),
		});
		const view = await service.view(YEAR);
		const of = (key: string) => view.checks.find((c) => c.key === key);
		expect([of('cash')?.count, of('transfers')?.count, of('depreciation')?.count, of('payroll')?.count]).toEqual([
			2, 1, 2, 1,
		]);
		// C-19 (second-pass review): staff on the rolls and no run at all never passes.
		expect(await stateOf(build({ runs: [] }).service, 'payroll')).toMatchObject({ state: 'attention', count: 12 });
		const paid = ALL_RUNS.map((r) => (r.month === '2027-03' ? { ...r, status: 'paid' } : r));
		expect(await stateOf(build({ runs: paid }).service, 'payroll')).toMatchObject({ state: 'ok' });
		const draft = ALL_RUNS.map((r) => (r.month === '2027-03' ? { ...r, status: 'draft' } : r));
		expect(await stateOf(build({ runs: draft }).service, 'payroll')).toMatchObject({ state: 'attention' });
	});

	it('wants a run for every month someone was on the rolls from the books start, none for a month nobody was (C-19)', async () => {
		// Everyone left in January, or joins after the year: the months after are not wanted.
		const gone = build({
			runs: ALL_RUNS.filter((r) => r.month <= '2027-01'),
			employees: [
				{ joinedOn: '2025-06-01', leftOn: '2027-01-31' },
				{ joinedOn: '2027-04-01', leftOn: null },
			],
		});
		expect(await stateOf(gone.service, 'payroll')).toMatchObject({ state: 'ok' });
		// Nobody on the rolls at all: not in use.
		const nobody = build({ runs: [], employees: [{ joinedOn: '2025-06-01', leftOn: '2026-03-31' }] });
		expect(await stateOf(nobody.service, 'payroll')).toMatchObject({ state: 'not_in_use' });
		// One day of March is enough: leaving on 1 March, or joining on 31 March.
		for (const employees of [
			[{ joinedOn: '2025-06-01', leftOn: '2027-03-01' }],
			[{ joinedOn: '2027-03-31', leftOn: null }],
		])
			expect(await stateOf(build({ runs: ALL_RUNS.slice(0, 11), employees }).service, 'payroll')).toMatchObject({
				state: 'attention',
				count: 1,
			});
		// Books from 1 January: the months before were outside these books.
		const lateBooks = build({
			runs: ALL_RUNS.filter((r) => r.month >= '2027-01'),
			profile: { kind: 'proprietorship', booksStartOn: '2027-01-01' },
		});
		expect(await stateOf(lateBooks.service, 'payroll')).toMatchObject({ state: 'ok' });
		const view = await lateBooks.service.view(YEAR);
		expect(view.payroll.map((p) => p.month)).toEqual(['2027-01', '2027-02', '2027-03']);
	});

	it('needs each active GSTIN’s own returns: GSTR-1 and 3B (quarterly under QRMP), CMP-08, GSTR-6', async () => {
		const { service } = build({
			registrations: [
				{ id: 'reg_wb', terms: [terms('2017-07-01')] },
				{ id: 'reg_qrmp', terms: [terms('2017-07-01', { scheme: 'qrmp' })] },
				{ id: 'reg_fair', terms: [terms('2017-07-01', { kind: 'casual' })] },
				{ id: 'reg_comp', terms: [terms('2017-07-01', { kind: 'composition' })] },
				{ id: 'reg_isd', terms: [terms('2017-07-01', { kind: 'isd' })] },
				{ id: 'reg_shut', active: false, terms: [terms('2017-07-01')] },
				// Registered in January: three months of the year.
				{ id: 'reg_new', terms: [terms('2027-01-01')] },
			],
			filings: [
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-04' },
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-04' },
				// Composition files no GSTR-1, so this one doesn't count; its CMP-08 does.
				{ gstRegistrationId: 'reg_comp', returnType: 'GSTR-1', month: '2026-04' },
				{ gstRegistrationId: 'reg_comp', returnType: 'CMP-08', month: '2026-06' },
			],
		});
		// 24 regular + 8 quarterly + 24 casual + 4 CMP-08 + 12 GSTR-6 + 6 from January; 3 of them filed.
		expect(await stateOf(service, 'gst')).toMatchObject({ state: 'attention', count: 3, of: 78 });
	});

	it('reads the closing entries posted, out of date when reversed, gone or different', async () => {
		const voucher = (lines: unknown[], reversedById: string | null = null) => ({ id: 'jv_c', reversedById, lines });
		const closing = async (vouchers: Record<string, unknown>) =>
			stateOf(build({ saved: record({ closingVoucherId: 'jv_c' }), vouchers }).service, 'closing');
		expect(await closing({ jv_c: voucher(WANTED) })).toMatchObject({ state: 'ok', count: 0 });
		expect(await closing({ jv_c: voucher(WANTED, 'jv_undo') })).toMatchObject({ state: 'attention', count: 1 });
		expect(await closing({})).toMatchObject({ state: 'attention', count: 1 });
		expect(await closing({ jv_c: voucher(WANTED.slice(1)) })).toMatchObject({ state: 'attention', count: 1 });
		const posted = await build({
			saved: record({ closingVoucherId: 'jv_c' }),
			vouchers: { jv_c: voucher(WANTED) },
		}).service.view(YEAR);
		expect([posted.canPostClosing, posted.canClose, posted.done]).toEqual([false, true, 10]);
		const closed = await build({
			saved: record({ closingVoucherId: 'jv_c', closedAt: at, closedBy: 'adm_ca' }),
			vouchers: { jv_c: voucher(WANTED) },
		}).service.view(YEAR);
		expect([closed.canPostClosing, closed.canClose]).toEqual([false, false]);
	});
});

describe('confirming accruals and suspense (T3)', () => {
	it('confirms accruals with who and when, and keeps, sets or clears the suspense note', async () => {
		const { service, saved } = build({ saved: null });
		await service.confirm(YEAR, { accruals: true, suspenseNote: null, profitChoice: null, revision: 0 }, ca, now);
		expect(saved()).toMatchObject({
			accrualsConfirmedBy: 'adm_ca',
			accrualsConfirmedAt: at,
			suspenseNote: null,
			updatedAt: at,
		});
		await service.confirm(
			YEAR,
			{ accruals: false, suspenseNote: 'Carried to next year', profitChoice: null, revision: 1 },
			ca,
			now,
		);
		expect(saved()).toMatchObject({ accrualsConfirmedBy: 'adm_ca', suspenseNote: 'Carried to next year' });
		await service.confirm(YEAR, { accruals: false, suspenseNote: null, profitChoice: null, revision: 2 }, ca, now);
		expect(saved()?.suspenseNote).toBe('Carried to next year');
		await service.confirm(YEAR, { accruals: false, suspenseNote: '', profitChoice: null, revision: 3 }, ca, now);
		expect(saved()?.suspenseNote).toBeNull();
		const nobody = build({ saved: null });
		await nobody.service.confirm(
			YEAR,
			{ accruals: true, suspenseNote: null, profitChoice: null, revision: 0 },
			undefined,
			now,
		);
		expect(nobody.saved()?.accrualsConfirmedBy).toBeNull();
	});

	it('goes over the year as the page read it, and the year of before is refused', async () => {
		const { service, saved } = build();
		const { revision } = await service.view(YEAR);
		const carried = (suspenseNote: string, over: number) =>
			service.confirm(YEAR, { accruals: false, suspenseNote, profitChoice: null, revision: over }, ca, now);
		expect((await carried('Looked into', revision)).revision).toBe(revision + 1);
		await expect(carried('Typed on the page opened before', revision)).rejects.toMatchObject({
			status: 409,
			...refusal('year_close_changed'),
		});
		expect(saved()?.suspenseNote).toBe('Looked into');
	});

	it('refuses once the year is closed', async () => {
		await expect(
			build({ saved: record({ closedAt: at }) }).service.confirm(
				YEAR,
				{ accruals: true, suspenseNote: null, profitChoice: null, revision: 0 },
				ca,
				now,
			),
		).rejects.toMatchObject(refusal('year_closed'));
	});
});

describe('posting the closing entries (T3)', () => {
	it('posts every income and expense ledger to nothing, the profit to Profit and loss, on the year’s last day', async () => {
		const { service, ledger, transactions, saved } = build();
		const view = await service.postClosing(YEAR, ca, now);
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
		const [request, context, by] = ledger.post.mock.calls[0] as unknown as [
			Record<string, unknown>,
			unknown,
			unknown,
		];
		expect(request).toMatchObject({
			kind: 'journal',
			date: '2027-03-31',
			narration: 'Closing entries for 2026-27',
			source: { type: 'yearClose', id: YEAR, number: null },
			lines: [
				{ ledger: { id: 'led_sales' }, locationId: 'loc_bar', debitPaise: 100_000 },
				{ ledger: { id: 'led_rent' }, locationId: 'loc_bar', creditPaise: 40_000 },
				{ ledger: { id: 'led_pl' }, locationId: 'loc_bar', creditPaise: 60_000 },
			],
		});
		expect(String(request['idempotencyKey'])).toMatch(/^yearClose:2026-27:/);
		expect([context, by]).toEqual([{ session: 'tx' }, 'adm_ca']);
		expect(saved()).toMatchObject({ closingVoucherId: 'jv_close_1', profitPaise: 60_000, updatedAt: at });
		expect(view.checks.find((c) => c.key === 'closing')?.state).toBe('ok');
		expect(ledger.reverseForDocument).not.toHaveBeenCalled();
	});

	it('reverses closing entries gone out of date before posting them again, skipping ones already reversed or gone', async () => {
		const source = { type: 'yearClose', id: YEAR, number: null };
		const stale = { id: 'jv_old', source, reversedById: null, lines: WANTED.slice(1) };
		const { service, ledger, saved } = build({
			saved: record({ closingVoucherId: 'jv_old', closingRun: 1 }),
			vouchers: { jv_old: stale },
		});
		await service.postClosing(YEAR, ca, now);
		// One transaction turns the old entry round and posts the new one, under the run's own key (NB-30).
		expect(ledger.reverseForDocument.mock.calls).toEqual([
			[
				'jv_old',
				{
					date: '2027-03-31',
					reason: 'The year changed after its closing entries; posted again',
					idempotencyKey: 'yearCloseUndo:jv_old',
				},
				{ session: 'tx' },
				'adm_ca',
				true,
				{ yearEndStep: true },
			],
		]);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: 'yearClose:2026-27:2' });
		expect(saved()).toMatchObject({ closingVoucherId: 'jv_close_1', closingRun: 2 });
		const undone = build({
			saved: record({ closingVoucherId: 'jv_old' }),
			vouchers: { jv_old: { ...stale, reversedById: 'jv_undo' } },
		});
		await undone.service.postClosing(YEAR, ca, now);
		expect(undone.ledger.reverseForDocument).not.toHaveBeenCalled();
		const gone = build({ saved: record({ closingVoucherId: 'jv_gone' }) });
		await gone.service.postClosing(YEAR, undefined, now);
		expect(gone.ledger.reverseForDocument).not.toHaveBeenCalled();
		expect(gone.ledger.post).toHaveBeenCalledTimes(1);
		expect(gone.ledger.post.mock.calls[0]?.[2]).toBeNull();
	});

	it('finds an entry an unfinished earlier run left standing by its source, and only the Administrator turns it round (NB-30)', async () => {
		const left = {
			id: 'jv_left',
			source: { type: 'yearClose', id: YEAR, number: null },
			reversedById: null,
			lines: WANTED,
		};
		// The record never heard of it.
		const { service, ledger, saved } = build({ vouchers: { jv_left: left } });
		await service.postClosing(YEAR, undefined, now);
		expect(ledger.reverseForDocument.mock.calls[0]?.slice(0, 1)).toEqual(['jv_left']);
		expect(ledger.reverseForDocument.mock.calls[0]?.[4]).toBe(false);
		expect(saved()?.closingVoucherId).toBe('jv_close_1');
		const manager = build({ vouchers: { jv_left: left }, superAdmin: false });
		await expect(manager.service.postClosing(YEAR, ca, now)).rejects.toMatchObject(
			refusal('reverse_super_admin_only'),
		);
		expect(manager.ledger.post).not.toHaveBeenCalled();
		expect(manager.store.save).not.toHaveBeenCalled();
	});

	it('refuses the second of two people posting at the same moment, before anything is posted (NB-30)', async () => {
		const { service, store, ledger } = build();
		const read = store.get.getMockImplementation() as (year: string) => Promise<YearCloseRecord | null>;
		// The other person's claim lands between this person's read and their save.
		store.get.mockImplementation(async (year) => {
			const found = await read(year);
			return found && { ...found, revision: 7 };
		});
		await expect(service.postClosing(YEAR, ca, now)).rejects.toMatchObject(refusal('year_close_changed'));
		expect(ledger.post).not.toHaveBeenCalled();
		// Anything else the store says is passed on as it is.
		const broken = build();
		broken.store.save.mockRejectedValueOnce(new Error('the database is away'));
		await expect(broken.service.postClosing(YEAR, ca, now)).rejects.toThrow('the database is away');
	});

	it('refuses while checks are open, once posted, and when the year has nothing to close', async () => {
		await expect(build({ cashOpen: 1 }).service.postClosing(YEAR, ca, now)).rejects.toMatchObject(
			refusal('year_close_checks_open'),
		);
		const posted = build({
			saved: record({ closingVoucherId: 'jv_c' }),
			vouchers: { jv_c: { id: 'jv_c', reversedById: null, lines: WANTED } },
		});
		await expect(posted.service.postClosing(YEAR, ca, now)).rejects.toMatchObject(
			refusal('year_close_checks_open'),
		);
		await expect(build({ balances: {} }).service.postClosing(YEAR, ca, now)).rejects.toMatchObject(
			refusal('year_close_nothing'),
		);
	});
});

describe('closing and locking the year (T3)', () => {
	const ready = () =>
		build({
			saved: record({ closingVoucherId: 'jv_c' }),
			vouchers: { jv_c: { id: 'jv_c', reversedById: null, lines: WANTED } },
		});

	it('locks every month and every part of the books for everyone, and records who closed it', async () => {
		const { service, ledger, saved } = ready();
		const view = await service.close(YEAR, ca, now);
		expect(ledger.lockPeriods).toHaveBeenCalledWith(
			{
				months: [
					'2026-04',
					'2026-05',
					'2026-06',
					'2026-07',
					'2026-08',
					'2026-09',
					'2026-10',
					'2026-11',
					'2026-12',
					'2027-01',
					'2027-02',
					'2027-03',
				],
				parts: [...BOOK_PARTS],
				state: 'locked',
				reason: 'Year 2026-27 closed',
			},
			ca,
			{ session: 'tx' },
		);
		expect(saved()).toMatchObject({ closedBy: 'adm_ca', closedAt: at, updatedAt: at, stockBasis: [] });
		expect(view).toMatchObject({ closedAt: at, closedBy: 'adm_ca', canClose: false });
		const nobody = ready();
		await nobody.service.close(YEAR, undefined, now);
		expect(nobody.saved()?.closedBy).toBeNull();
	});

	it('saves nothing when an entry came into the year each time the checks were judged, and says so', async () => {
		const { service, ledger, store, saved } = ready();
		ledger.savedUnlessPosted.mockImplementationOnce(async (_months, work) => {
			await work();
			return null;
		});
		await expect(service.close(YEAR, ca, now)).rejects.toMatchObject(refusal('year_close_changed'));
		expect(ledger.savedUnlessPosted.mock.calls[0]?.[0]).toHaveLength(12);
		expect([saved()?.closedAt, store.save.mock.calls, ledger.lockPeriods.mock.calls]).toEqual([null, [], []]);
	});

	it('refuses a year closed already and one whose closing entries aren’t posted', async () => {
		const closed = build({
			saved: record({ closingVoucherId: 'jv_c', closedAt: at }),
			vouchers: { jv_c: { id: 'jv_c', reversedById: null, lines: WANTED } },
		});
		await expect(closed.service.close(YEAR, ca, now)).rejects.toMatchObject(refusal('year_closed'));
		await expect(build().service.close(YEAR, ca, now)).rejects.toMatchObject(refusal('year_close_checks_open'));
	});
});

describe('the year-close routes and wiring', () => {
	it('hand each call to the service; reading needs accounts.index, preparing accounts.post, closing accounts.lock', () => {
		const years = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new YearCloseController(years as never);
		const confirm = { accruals: true, suspenseNote: null, profitChoice: null, revision: 0 };
		expect([
			c.view(YEAR),
			c.confirm(YEAR, confirm, ca),
			c.confirm(YEAR, confirm),
			c.postClosing(YEAR, ca),
			c.postClosing(YEAR),
			c.close(YEAR, ca),
			c.close(YEAR),
		]).toEqual([
			['view', YEAR],
			['confirm', YEAR, confirm, ca],
			['confirm', YEAR, confirm, undefined],
			['postClosing', YEAR, ca],
			['postClosing', YEAR, undefined],
			['close', YEAR, ca],
			['close', YEAR, undefined],
		]);
		const perm = (m: keyof YearCloseController) =>
			new Reflector().get(PERMISSIONS_KEY, YearCloseController.prototype[m]);
		expect([perm('view'), perm('confirm'), perm('postClosing'), perm('close')]).toEqual([
			['accounts.index'],
			['accounts.post'],
			['accounts.post'],
			['accounts.lock'],
		]);
		expect(Reflect.getMetadata('controllers', LedgerModule)).toContain(YearCloseController);
		expect(Reflect.getMetadata('providers', LedgerModule)).toContain(YearCloseService);
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(YEAR_CLOSE_REPOSITORY);
	});
});

describe('the audit fixes at the year’s end (V-15, B-07, DT-06)', () => {
	/** ₹10,000 sits idle in the SBI account all year; the fixed deposit holds ₹2,00,000; the old account is empty. */
	const IDLE = {
		...BALANCES,
		'2027-03-31|loc_bar': { ...BALANCES['2027-03-31|loc_bar'], led_sbi: 1_000_000, led_fd: 20_000_000 },
	};
	const BANKS = [
		{ id: 'bank_sbi', ledgerId: 'led_sbi', shortName: 'SBI savings', active: true },
		{ id: 'bank_fd', ledgerId: 'led_fd', shortName: 'HDFC FD', active: true },
		{ id: 'bank_old', ledgerId: 'led_old', shortName: 'Old current', active: false },
	];
	const bankView = async (options: Options) => {
		const view = await build({ balances: IDLE, banks: BANKS, summary: {}, ...options }).service.view(YEAR);
		return { check: view.checks.find((c) => c.key === 'banks'), banks: view.banks };
	};

	it('leaves out an account switched off with nothing in it, and waits for an idle one’s balance', async () => {
		const { check, banks } = await bankView({});
		expect(check).toMatchObject({ state: 'attention', count: 0, of: 2 });
		expect(banks).toEqual([
			{
				bankAccountId: 'bank_sbi',
				name: 'SBI savings',
				state: 'open',
				booksPaise: 1_000_000,
				confirmedPaise: null,
			},
			{ bankAccountId: 'bank_fd', name: 'HDFC FD', state: 'open', booksPaise: 20_000_000, confirmedPaise: null },
			{ bankAccountId: 'bank_old', name: 'Old current', state: 'left_out', booksPaise: 0, confirmedPaise: null },
		]);
		expect(await stateOf(build({ banks: [BANKS[2]] }).service, 'banks')).toMatchObject({ state: 'not_in_use' });
	});

	it('takes a confirmed statement balance that agrees with the books, and every line of the year accepted', async () => {
		const confirmed = (paise: number) => ({ paise, by: 'adm_acc', at });
		const { check, banks } = await bankView({
			saved: record({ bankBalances: { bank_sbi: confirmed(1_000_000), bank_fd: confirmed(19_999_900) } }),
			bankLines: { bank_sbi: [], bank_fd: [] },
		});
		expect(check).toMatchObject({ state: 'attention', count: 1, of: 2 });
		expect(banks.map((b) => [b.bankAccountId, b.state, b.confirmedPaise])).toEqual([
			['bank_sbi', 'confirmed', 1_000_000],
			['bank_fd', 'open', 19_999_900],
			['bank_old', 'left_out', null],
		]);
		const unmatched = await bankView({
			saved: record({ bankBalances: { bank_sbi: confirmed(1_000_000) } }),
			banks: [BANKS[0]],
			bankLines: { bank_sbi: [{ status: 'unmatched' }] },
		});
		expect(unmatched.check).toMatchObject({ state: 'attention', count: 0, of: 1 });
	});

	it('never counts a statement that starts after the year as reconciling it (B-07)', async () => {
		const { check } = await bankView({
			banks: [BANKS[0]],
			summary: { bank_sbi: { lastDate: '2027-05-06' } },
			bankLines: { bank_sbi: [] },
		});
		expect(check).toMatchObject({ state: 'attention', count: 0, of: 1 });
	});

	it('saves a bank’s confirmed balance with who and when, takes it back, and refuses a closed year or a stranger', async () => {
		const { service, saved } = build({ balances: IDLE, banks: BANKS, summary: {}, bankLines: { bank_sbi: [] } });
		const view = await service.confirmBank(YEAR, 'bank_sbi', { statementBalanceINR: 10_000 }, ca, now);
		expect(saved()?.bankBalances).toEqual({ bank_sbi: { paise: 1_000_000, by: 'adm_ca', at } });
		expect(view.banks[0]).toMatchObject({ state: 'confirmed', confirmedPaise: 1_000_000 });
		await service.confirmBank(YEAR, 'bank_fd', { statementBalanceINR: -2_500.5 }, undefined, now);
		expect(saved()?.bankBalances?.['bank_fd']).toEqual({ paise: -250_050, by: null, at });
		await service.confirmBank(YEAR, 'bank_sbi', { statementBalanceINR: null }, ca, now);
		expect(Object.keys(saved()?.bankBalances ?? {})).toEqual(['bank_fd']);
		const fresh = build({ saved: null, banks: BANKS, summary: {} });
		await fresh.service.confirmBank(YEAR, 'bank_sbi', { statementBalanceINR: null }, ca, now);
		expect(fresh.saved()?.bankBalances).toEqual({});
		await expect(service.confirmBank(YEAR, 'bank_gone', { statementBalanceINR: 1 }, ca, now)).rejects.toMatchObject(
			refusal('bank_account_not_found'),
		);
		await expect(
			build({ saved: record({ closedAt: at }) }).service.confirmBank(
				YEAR,
				'bank_1',
				{ statementBalanceINR: 1 },
				ca,
				now,
			),
		).rejects.toMatchObject(refusal('year_closed'));
	});

	it('works only on a finished year inside the books (DT-06)', async () => {
		const open = build({ saved: null });
		const today = new Date('2026-12-12T06:00:00.000Z');
		const confirm = { accruals: true, suspenseNote: null, profitChoice: null, revision: 0 };
		await expect(open.service.confirm(YEAR, confirm, ca, today)).rejects.toMatchObject(refusal('year_not_over'));
		await expect(open.service.postClosing(YEAR, ca, today)).rejects.toMatchObject(refusal('year_not_over'));
		await expect(open.service.close(YEAR, ca, today)).rejects.toMatchObject(refusal('year_not_over'));
		await expect(
			open.service.confirmBank(YEAR, 'bank_1', { statementBalanceINR: 0 }, ca, today),
		).rejects.toMatchObject(refusal('year_not_over'));
		const early = build({ saved: null, profile: { kind: 'proprietorship', booksStartOn: '2027-04-01' } });
		await expect(early.service.confirm(YEAR, confirm, ca, now)).rejects.toMatchObject(refusal('year_before_books'));
		expect(open.store.save).not.toHaveBeenCalled();
	});

	it('hands a bank’s confirmation to the service with accounts.post', () => {
		const years = { confirmBank: vi.fn((...args: unknown[]) => ['confirmBank', ...args]) };
		const c = new YearCloseController(years as never);
		const body = { statementBalanceINR: 10_000 };
		expect([c.confirmBank(YEAR, 'bank_sbi', body, ca), c.confirmBank(YEAR, 'bank_sbi', body)]).toEqual([
			['confirmBank', YEAR, 'bank_sbi', body, ca],
			['confirmBank', YEAR, 'bank_sbi', body, undefined],
		]);
		expect(new Reflector().get(PERMISSIONS_KEY, YearCloseController.prototype.confirmBank)).toEqual([
			'accounts.post',
		]);
	});
});

describe('the year-end stock and payroll marks (A-27, C-19)', () => {
	const today = now;
	const far = {
		stock: {
			yearEnd: '2027-03-31',
			locations: [],
			farCounts: [
				{ countId: 'sc_late', number: 'SC/27-28/000004', locationId: 'loc_bar', countedOn: '2027-06-10' },
			],
		},
		posted: 0,
		open: 0,
		unsettled: 1,
	};

	it('keeps the owner’s not-counted note with the reason, name and time, takes it back, and refuses anyone else', async () => {
		const { service, saved } = build();
		await service.stockNotCounted(YEAR, { locationId: 'loc_bar', reason: 'Godown flooded in March' }, ca, today);
		expect(saved()?.stockNotCounted).toEqual({
			loc_bar: { reason: 'Godown flooded in March', by: 'adm_ca', byName: 'Name of adm_ca', at },
		});
		await service.stockNotCounted(
			YEAR,
			{ locationId: null, reason: 'Every godown sealed by the court' },
			undefined,
			today,
		);
		expect(saved()?.stockNotCounted?.['*']).toEqual({
			reason: 'Every godown sealed by the court',
			by: null,
			byName: '',
			at,
		});
		await service.stockNotCounted(YEAR, { locationId: 'loc_bar', reason: null }, ca, today);
		expect(Object.keys(saved()?.stockNotCounted ?? {})).toEqual(['*']);
		const fresh = build({ saved: null });
		await fresh.service.stockNotCounted(YEAR, { locationId: null, reason: null }, ca, today);
		expect(fresh.saved()?.stockNotCounted).toEqual({});
		await expect(
			build({ superAdmin: false }).service.stockNotCounted(YEAR, { locationId: null, reason: null }, ca, today),
		).rejects.toMatchObject(refusal('stock_not_counted_super_admin_only'));
		await expect(
			build({ saved: record({ closedAt: at }) }).service.stockNotCounted(
				YEAR,
				{ locationId: null, reason: 'Godown flooded in March' },
				ca,
				today,
			),
		).rejects.toMatchObject(refusal('year_closed'));
	});

	it('accepts a full count further than the distance with a reason, takes it back, and only such a count', async () => {
		const { service, saved } = build({ stock: far });
		await service.acceptCount(YEAR, 'sc_late', { reason: 'Counted after the Puja rush' }, ca, today);
		expect(saved()?.stockCountsAccepted?.['sc_late']).toMatchObject({ reason: 'Counted after the Puja rush' });
		await service.acceptCount(YEAR, 'sc_late', { reason: null }, ca, today);
		expect(saved()?.stockCountsAccepted).toEqual({});
		await service.acceptCount(YEAR, 'sc_other', { reason: null }, ca, today);
		await expect(
			service.acceptCount(YEAR, 'sc_other', { reason: 'Counted after the Puja rush' }, ca, today),
		).rejects.toMatchObject(refusal('year_end_count_not_far'));
		await expect(
			build({ stock: { ...SETTLED, stock: null } as never }).service.acceptCount(
				YEAR,
				'sc_late',
				{ reason: 'Counted after the Puja rush' },
				ca,
				today,
			),
		).rejects.toMatchObject(refusal('year_end_count_not_far'));
		const fresh = build({ saved: null, stock: far });
		await fresh.service.acceptCount(YEAR, 'sc_late', { reason: null }, ca, today);
		expect(fresh.saved()?.stockCountsAccepted).toEqual({});
	});

	it('marks months paid outside the app with the reason, shows them, takes them back, and only the year’s months', async () => {
		const { service, saved } = build({ runs: ALL_RUNS.filter((r) => r.month > '2026-05') });
		expect(await stateOf(service, 'payroll')).toMatchObject({ state: 'attention', count: 2 });
		const view = await service.payrollOutside(
			YEAR,
			{ months: ['2026-04', '2026-05'], reason: 'Paid in cash by the owner' },
			ca,
			today,
		);
		expect(view.checks.find((c) => c.key === 'payroll')).toMatchObject({ state: 'ok' });
		expect(view.payroll.slice(0, 3)).toEqual([
			{
				month: '2026-04',
				state: 'outside',
				outside: expect.objectContaining({ reason: 'Paid in cash by the owner' }),
			},
			{ month: '2026-05', state: 'outside', outside: expect.objectContaining({ by: 'adm_ca' }) },
			{ month: '2026-06', state: 'posted', outside: null },
		]);
		await service.payrollOutside(YEAR, { months: ['2026-04'], reason: null }, ca, today);
		expect(Object.keys(saved()?.payrollOutside ?? {})).toEqual(['2026-05']);
		await expect(
			service.payrollOutside(YEAR, { months: ['2027-04'], reason: 'Paid in cash by the owner' }, ca, today),
		).rejects.toMatchObject(refusal('payroll_month_outside_year'));
		const fresh = build({ saved: null });
		await fresh.service.payrollOutside(YEAR, { months: ['2026-04'], reason: null }, ca, today);
		expect(fresh.saved()?.payrollOutside).toEqual({});
	});

	it('hands a count’s worked-back lines to the year-end stock service with the year’s span', async () => {
		const { service, yearEndStock } = build();
		expect(await service.countLines(YEAR, 'sc_1')).toEqual([
			'workedBack',
			expect.objectContaining({ from: '2026-04-01', to: '2027-03-31' }),
			'sc_1',
		]);
		expect(yearEndStock.workedBack).toHaveBeenCalledTimes(1);
	});

	it('keeps no stock basis when the year closes with no warehouse keeping stock', async () => {
		const { service, saved } = build({
			saved: record({ closingVoucherId: 'jv_c' }),
			vouchers: { jv_c: { id: 'jv_c', reversedById: null, lines: WANTED } },
			locations: [
				{ id: 'loc_bar', name: 'Bar', active: true, warehouse: false, createdAt: '2026-01-01T00:00:00.000Z' },
			],
		});
		await service.close(YEAR, ca, today);
		expect(saved()).not.toHaveProperty('stockBasis');
	});

	it('reads the year from the company’s own first month', async () => {
		const july = build({
			profile: { kind: 'proprietorship', financialYearStartMonth: 7 },
			runs: [],
			employees: [],
		});
		expect(await july.service.view(YEAR)).toMatchObject({ from: '2026-07-01', to: '2027-06-30' });
	});

	it('routes each mark with its permission: reading the lines accounts.index, the marks accounts.lock', () => {
		const years = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new YearCloseController(years as never);
		const note = { locationId: null, reason: 'Godown flooded in March' };
		const accept = { reason: 'Counted after the Puja rush' };
		const outside = { months: ['2026-04'], reason: 'Paid in cash by the owner' };
		expect([
			c.countLines(YEAR, 'sc_1'),
			c.acceptCount(YEAR, 'sc_1', accept, ca),
			c.stockNotCounted(YEAR, note, ca),
			c.payrollOutside(YEAR, outside, ca),
		]).toEqual([
			['countLines', YEAR, 'sc_1'],
			['acceptCount', YEAR, 'sc_1', accept, ca],
			['stockNotCounted', YEAR, note, ca],
			['payrollOutside', YEAR, outside, ca],
		]);
		const perm = (m: keyof YearCloseController) =>
			new Reflector().get(PERMISSIONS_KEY, YearCloseController.prototype[m]);
		expect([perm('countLines'), perm('acceptCount'), perm('stockNotCounted'), perm('payrollOutside')]).toEqual([
			['accounts.index'],
			['accounts.lock'],
			['accounts.lock'],
			['accounts.lock'],
		]);
	});
});
