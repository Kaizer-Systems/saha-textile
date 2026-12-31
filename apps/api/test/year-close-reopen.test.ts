import { Reflector } from '@nestjs/core';
import { YearReopenRequest, type YearCloseEvent } from '@saha-textile/contracts';
import type { YearCloseRecord } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { YearCloseController } from '../src/ledger/year-close';
import { dayRefusal } from './day-checks';
import { WANTED, YEAR, build, ca, now, record, refusal, stateOf, type Options } from './year-close-harness';

/**
 * Reopening a closed year (C-10): the Administrator asks, a second person who may lock months answers, and the year's
 * closing entries are out of date from then; a finalised year never reopens; and years close in order (DT-06).
 */

const NEXT = '2027-28';
const BEFORE = '2025-26';
const closedAt = '2027-04-20T06:00:00.000Z';
/** The day the year is asked to reopen, 10:30 in the morning in India. */
const day = '2027-06-01T05:00:00.000Z';
const today = new Date(day);
const reason = 'A supplier’s March bill was left out';
const administrator = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;

const closingVoucher = {
	id: 'jv_c',
	source: { type: 'yearClose', id: YEAR, number: null },
	reversedById: null,
	lines: WANTED,
};
const closed = (over: Partial<YearCloseRecord> = {}) =>
	record({ closingVoucherId: 'jv_c', profitPaise: 60_000, closedAt, closedBy: 'adm_ca', ...over });
/** The year closed, with the Administrator and the CA both able to lock months. */
const shut = (options: Options = {}) =>
	build({
		saved: closed(),
		vouchers: { jv_c: closingVoucher },
		lockHolders: ['adm_owner', 'adm_ca'],
		...options,
	});
const waiting = (over: Partial<YearReopenRequest> = {}): YearReopenRequest => ({
	id: 'yrr_1',
	reason,
	askedBy: 'adm_owner',
	askedByName: 'Name of adm_owner',
	askedAt: day,
	lapsesOn: '2027-06-08',
	...over,
});
/** The year's record and its line in the edit log, both given to the one step. */
const inOneStep = ({ store, log }: Pick<ReturnType<typeof build>, 'store' | 'log'>) =>
	expect([store.save.mock.calls.at(-1)?.[1], log.append.mock.calls.at(-1)?.[1]]).toEqual([
		{ session: 'tx' },
		{ session: 'tx' },
	]);
const kinds = (history: readonly YearCloseEvent[]) => history.map((e) => e.kind);
/** A dated entry that gives a request so many days to be answered (made up for the test). */
const requestDays = (days: number, from = '2020-04-01') => ({
	key: 'year_reopen_request_days',
	days,
	from,
	to: null,
	kinds: null,
	testedOn: 'document_date',
});

describe('asking to reopen a closed year (C-10)', () => {
	it('waits for a second person when someone else may lock months, for the days the rule data gives', async () => {
		const { service, saved, store, log, ledger } = shut({ yearRules: [requestDays(5)] });
		const view = await service.askReopen(YEAR, { reason }, administrator, today);
		expect(saved()?.reopenRequest).toMatchObject({
			reason,
			askedBy: 'adm_owner',
			askedByName: 'Name of adm_owner',
			askedAt: day,
			lapsesOn: '2027-06-06',
		});
		expect(YearReopenRequest.safeParse(saved()?.reopenRequest).success).toBe(true);
		// Still closed: only the answer opens it.
		expect(view).toMatchObject({ closedAt, reopenRequest: { reason }, reopenBlocked: null });
		expect(view.lockHolders).toEqual([
			{ userId: 'adm_owner', name: 'Name of adm_owner' },
			{ userId: 'adm_ca', name: 'Name of adm_ca' },
		]);
		// The one close it had before the history was kept is read from the record itself.
		expect(view.history).toEqual([
			expect.objectContaining({ kind: 'closed', by: 'adm_ca', byName: 'Name of adm_ca', at: closedAt }),
			expect.objectContaining({ kind: 'reopen_asked', by: 'adm_owner', reason, at: day }),
		]);
		expect(log.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'accounts.year.reopen_asked',
			actorUserId: 'adm_owner',
			entityType: 'yearClose',
			entityId: YEAR,
			retentionTier: 'books',
			metadata: { reason, lapsesOn: '2027-06-06' },
		});
		inOneStep({ store, log });
		expect(ledger.lockPeriods).not.toHaveBeenCalled();
	});

	it('waits until it is answered where no rule in force on the day gives the days', async () => {
		const { service, saved } = shut({ yearRules: [requestDays(5, '2027-06-02')] });
		await service.askReopen(YEAR, { reason }, administrator, today);
		expect(saved()?.reopenRequest?.lapsesOn).toBeNull();
	});

	it('takes one request at a time; one nobody answered in time leaves its line and another may be asked', async () => {
		const standing = shut({ saved: closed({ reopenRequest: waiting() }) });
		await expect(standing.service.askReopen(YEAR, { reason }, administrator, today)).rejects.toMatchObject(
			refusal('year_reopen_already_asked'),
		);
		expect(standing.store.save).not.toHaveBeenCalled();
		const lapsed = shut({
			saved: closed({ reopenRequest: waiting({ reason: 'An older reason', lapsesOn: '2027-05-31' }) }),
		});
		// A lapsed request is not shown as one that waits.
		expect((await lapsed.service.view(YEAR, today)).reopenRequest).toBeNull();
		const view = await lapsed.service.askReopen(YEAR, { reason }, administrator, today);
		expect(kinds(view.history)).toEqual(['closed', 'reopen_lapsed', 'reopen_asked']);
		expect(view.history[1]).toMatchObject({
			by: null,
			reason: 'An older reason',
			askedByName: 'Name of adm_owner',
		});
		expect(view.reopenRequest?.reason).toBe(reason);
	});

	it('goes ahead alone, the reason kept, when nobody else may lock months', async () => {
		for (const lockHolders of [['adm_owner'], undefined]) {
			const { service, saved, log, transactions } = build({
				saved: closed(),
				vouchers: { jv_c: closingVoucher },
				...(lockHolders ? { lockHolders } : {}),
			});
			const view = await service.askReopen(YEAR, { reason }, administrator, today);
			expect(saved()).toMatchObject({
				closedAt: null,
				closedBy: null,
				reopenRequest: null,
				closingStaleSince: day,
			});
			expect(kinds(view.history)).toEqual(['closed', 'reopen_asked', 'reopened']);
			expect(view.history[2]).toMatchObject({ alone: true, reason, askedByName: 'Name of adm_owner' });
			// Open again: no holders are listed, and it can't be asked to reopen.
			expect(view).toMatchObject({ lockHolders: [], reopenBlocked: 'year_not_closed', closingOutOfDate: true });
			expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
			expect(log.append.mock.calls[0]?.[0]).toMatchObject({
				action: 'accounts.year.reopened',
				metadata: { reason, askedBy: 'Name of adm_owner', alone: true },
			});
			expect(log.append.mock.calls[0]?.[1]).toEqual({ session: 'tx' });
		}
	});

	it('is refused to anyone but the Administrator, for an open or a finalised year, and before a later closed year', async () => {
		const manager = shut({ superAdmin: false });
		await expect(manager.service.askReopen(YEAR, { reason }, ca, today)).rejects.toMatchObject(
			refusal('year_reopen_administrator_only'),
		);
		await expect(shut().service.askReopen(YEAR, { reason }, undefined, today)).rejects.toMatchObject(
			refusal('year_reopen_administrator_only'),
		);
		await expect(build().service.askReopen(YEAR, { reason }, administrator, today)).rejects.toMatchObject(
			refusal('year_not_closed'),
		);
		const finalised = closed({
			finalised: { basis: 'audited', on: '2027-05-20', reference: null, by: null, byName: '', at: day },
		});
		await expect(
			shut({ saved: finalised }).service.askReopen(YEAR, { reason }, administrator, today),
		).rejects.toMatchObject(refusal('year_finalised'));
		// Two later years closed: the earliest of them is named.
		const later = shut({
			others: { '2028-29': closed({ year: '2028-29' }), [NEXT]: closed({ year: NEXT }) },
		});
		await expect(later.service.askReopen(YEAR, { reason }, administrator, today)).rejects.toMatchObject({
			response: { message: 'year_later_closed', issues: [{ params: { year: NEXT } }] },
		});
		expect(await later.service.view(YEAR, today)).toMatchObject({
			reopenBlocked: 'year_later_closed',
			laterYear: NEXT,
		});
	});
});

describe('the second person’s answer (C-10)', () => {
	const answer = { requestId: 'yrr_1', approve: true, reason: '' };

	it('approved: opens the year in one transaction and tells the year after its opening changed', async () => {
		const { service, saved, others, store } = shut({
			saved: closed({ reopenRequest: waiting() }),
			others: { [NEXT]: record({ year: NEXT }) },
		});
		const view = await service.answerReopen(YEAR, answer, ca, today);
		expect(saved()).toMatchObject({
			closedAt: null,
			closedBy: null,
			reopenRequest: null,
			closingStaleSince: day,
			closingVoucherId: 'jv_c',
		});
		expect(view.history.at(-1)).toMatchObject({
			kind: 'reopened',
			by: 'adm_ca',
			byName: 'Name of adm_ca',
			reason,
			askedByName: 'Name of adm_owner',
			alone: false,
		});
		expect(others[NEXT]?.openingChanged).toEqual({ year: YEAR, at: day });
		// Both saves join the one transaction.
		expect(store.save.mock.calls.map(([, context]) => context)).toEqual([{ session: 'tx' }, { session: 'tx' }]);
		// The closing entries are out of date though their figures still agree, so they go again before the close.
		expect(await stateOf(service, 'closing')).toMatchObject({ state: 'attention', count: 1 });
		expect([view.canPostClosing, view.canClose]).toEqual([true, false]);
	});

	it('leaves nothing out of date in a year closed before closing entries were kept', async () => {
		const { service, saved } = shut({
			saved: closed({ closingVoucherId: null, reopenRequest: waiting() }),
		});
		await service.answerReopen(YEAR, answer, ca, today);
		expect(saved()?.closingStaleSince).toBeNull();
	});

	it('refused: the year stays closed and the request is closed with the reason', async () => {
		const { service, saved, store, log } = shut({ saved: closed({ reopenRequest: waiting() }) });
		const why = 'The bill goes in this year instead';
		const view = await service.answerReopen(YEAR, { ...answer, approve: false, reason: why }, ca, today);
		expect(saved()).toMatchObject({ closedAt, reopenRequest: null });
		expect(view.history.at(-1)).toMatchObject({
			kind: 'reopen_refused',
			by: 'adm_ca',
			reason: why,
			askedByName: 'Name of adm_owner',
		});
		expect(log.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'accounts.year.reopen_refused',
			metadata: { reason: why, requestId: 'yrr_1' },
		});
		inOneStep({ store, log });
	});

	it('is never the asker’s, nor nobody’s, and only for the request that was read, while it stands', async () => {
		const asked = () => shut({ saved: closed({ reopenRequest: waiting() }) });
		await expect(asked().service.answerReopen(YEAR, answer, administrator, today)).rejects.toMatchObject({
			status: 403,
			response: { message: 'year_reopen_not_the_asker' },
		});
		await expect(asked().service.answerReopen(YEAR, answer, undefined, today)).rejects.toMatchObject(
			refusal('year_reopen_not_the_asker'),
		);
		await expect(
			asked().service.answerReopen(YEAR, { ...answer, requestId: 'yrr_older' }, ca, today),
		).rejects.toMatchObject(refusal('year_reopen_no_request'));
		await expect(
			asked().service.answerReopen(YEAR, answer, ca, new Date('2027-06-09T05:00:00.000Z')),
		).rejects.toMatchObject(refusal('year_reopen_request_lapsed'));
		const later = shut({
			saved: closed({ reopenRequest: waiting() }),
			others: { [NEXT]: closed({ year: NEXT }) },
		});
		await expect(later.service.answerReopen(YEAR, answer, ca, today)).rejects.toMatchObject(
			refusal('year_later_closed'),
		);
	});

	it('of two answers at the same moment one is refused, and nothing is half reopened', async () => {
		const { service, saved, store } = shut({ saved: closed({ reopenRequest: waiting() }) });
		const read = store.get.getMockImplementation() as (year: string) => Promise<YearCloseRecord | null>;
		store.get.mockImplementationOnce(async (year) => {
			const found = await read(year);
			return found && { ...found, revision: 4 };
		});
		await expect(service.answerReopen(YEAR, answer, ca, today)).rejects.toMatchObject({
			status: 409,
			response: { message: 'year_close_changed' },
		});
		expect(saved()?.closedAt).toBe(closedAt);
	});
});

describe('a reopened year, posted and closed again (C-10, DT-06)', () => {
	it('posts its closing entries again, which clears that they were out of date', async () => {
		const { service, saved, ledger } = shut({
			saved: closed({ closedAt: null, closedBy: null, closingStaleSince: day, history: [] }),
		});
		const view = await service.postClosing(YEAR, administrator, today);
		expect(ledger.reverseForDocument.mock.calls.map(([id]) => id)).toEqual(['jv_c']);
		expect(saved()?.closingStaleSince).toBeNull();
		expect(view.closingOutOfDate).toBe(false);
		expect(view.checks.find((c) => c.key === 'closing')?.state).toBe('ok');
	});

	it('keeps its own “opening changed” until the year before is closed again', async () => {
		const openingChanged = { year: BEFORE, at: day };
		const saved = record({ closingVoucherId: 'jv_c', openingChanged });
		const open = build({
			saved,
			vouchers: { jv_c: closingVoucher },
			others: { [BEFORE]: record({ year: BEFORE }) },
		});
		expect((await open.service.view(YEAR)).openingChanged).toEqual(openingChanged);
		await open.service.postClosing(YEAR, administrator, today);
		expect(open.saved()?.openingChanged).toEqual(openingChanged);
		const done = build({
			saved,
			vouchers: { jv_c: closingVoucher },
			others: { [BEFORE]: closed({ year: BEFORE }) },
		});
		await done.service.postClosing(YEAR, administrator, today);
		expect(done.saved()?.openingChanged).toBeNull();
		// Nothing changed before it: nothing to keep.
		const plain = build({ others: { [BEFORE]: record({ year: BEFORE }) } });
		await plain.service.postClosing(YEAR, administrator, today);
		expect(plain.saved()?.openingChanged).toBeNull();
	});

	it('closes only after the year before it inside the books, and says which year it waits for', async () => {
		const ready = { saved: record({ closingVoucherId: 'jv_c' }), vouchers: { jv_c: closingVoucher } };
		const waits = build({ ...ready, profile: { kind: 'private_limited', booksStartOn: '2025-04-01' } });
		expect(await waits.service.view(YEAR)).toMatchObject({ waitsForYear: BEFORE, canClose: false });
		await expect(waits.service.close(YEAR, ca, now)).rejects.toMatchObject({
			response: { message: 'year_before_not_closed', issues: [{ params: { year: BEFORE } }] },
		});
		expect(waits.ledger.lockPeriods).not.toHaveBeenCalled();
		// The first year in the books waits for none; neither does one whose year before is closed.
		const first = build({ ...ready, profile: { kind: 'private_limited', booksStartOn: '2026-04-01' } });
		expect(await first.service.view(YEAR)).toMatchObject({ waitsForYear: null, canClose: true });
		const after = build({
			...ready,
			profile: { kind: 'private_limited', booksStartOn: '2025-04-01' },
			others: { [BEFORE]: closed({ year: BEFORE }) },
		});
		await after.service.close(YEAR, ca, now);
		expect(after.saved()?.history).toEqual([
			expect.objectContaining({ kind: 'closed', by: 'adm_ca', byName: 'Name of adm_ca', reason: null }),
		]);
		expect(after.log.append.mock.calls.map(([entry]) => entry['action'])).toEqual(['accounts.year.closed']);
	});

	it('adds each close to the history it has, and names nobody where nobody is known', async () => {
		const history = [
			{ kind: 'closed', by: null, byName: '', at: closedAt },
			{ kind: 'reopened', by: 'adm_ca', byName: 'Name of adm_ca', at: day },
		] as YearCloseEvent[];
		const { service, saved } = build({
			saved: record({ closingVoucherId: 'jv_c', history }),
			vouchers: { jv_c: closingVoucher },
		});
		await service.close(YEAR, undefined, now);
		expect(kinds(saved()?.history ?? [])).toEqual(['closed', 'reopened', 'closed']);
		expect(saved()?.history?.[2]).toMatchObject({ by: null, byName: '' });
		// A year closed by nobody known, before the history was kept.
		const old = shut({ saved: closed({ closedBy: null }) });
		expect((await old.service.view(YEAR)).history).toEqual([
			expect.objectContaining({ kind: 'closed', by: null, byName: '', at: closedAt }),
		]);
	});
});

describe('marking a closed year finalised (C-10)', () => {
	const write = { basis: 'audited', on: '2027-05-20', reference: 'UDIN 27000001ABCDEF1234' } as const;

	it('keeps the basis, the paper’s day and its reference, and the year never reopens', async () => {
		const { service, saved, store, log } = shut();
		const view = await service.finalise(YEAR, write, administrator, today);
		expect(saved()?.finalised).toEqual({ ...write, by: 'adm_owner', byName: 'Name of adm_owner', at: day });
		expect(view).toMatchObject({
			finalised: { basis: 'audited', on: '2027-05-20' },
			reopenBlocked: 'year_finalised',
			lockHolders: [],
			laterYear: null,
		});
		expect(view.history.at(-1)).toMatchObject({
			kind: 'finalised',
			basis: 'audited',
			on: '2027-05-20',
			reason: write.reference,
		});
		expect(log.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'accounts.year.finalised',
			metadata: { ...write },
		});
		inOneStep({ store, log });
	});

	it('closes a request that still waits, and leaves a lapsed one without another line', async () => {
		const asked = shut({ saved: closed({ reopenRequest: waiting() }) });
		const view = await asked.service.finalise(YEAR, write, administrator, today);
		expect(asked.saved()?.reopenRequest).toBeNull();
		expect(kinds(view.history)).toEqual(['closed', 'reopen_refused', 'finalised']);
		expect(view.history[1]).toMatchObject({
			reason: 'The year was marked finalised',
			askedByName: 'Name of adm_owner',
		});
		const lapsed = shut({ saved: closed({ reopenRequest: waiting({ lapsesOn: '2027-05-31' }) }) });
		expect(kinds((await lapsed.service.finalise(YEAR, write, administrator, today)).history)).toEqual([
			'closed',
			'finalised',
		]);
	});

	it('is the Administrator’s, once, for a closed year, on a day after the year that has come', async () => {
		await expect(shut({ superAdmin: false }).service.finalise(YEAR, write, ca, today)).rejects.toMatchObject(
			refusal('year_finalise_administrator_only'),
		);
		await expect(shut().service.finalise(YEAR, write, undefined, today)).rejects.toMatchObject(
			refusal('year_finalise_administrator_only'),
		);
		await expect(build().service.finalise(YEAR, write, administrator, today)).rejects.toMatchObject(
			refusal('year_not_closed'),
		);
		await expect(
			shut().service.finalise(YEAR, { ...write, on: '2027-06-02' }, administrator, today),
		).rejects.toMatchObject(dayRefusal('finalised_day_in_future'));
		await expect(
			shut().service.finalise(YEAR, { ...write, on: '2027-03-31' }, administrator, today),
		).rejects.toMatchObject(dayRefusal('finalised_day_inside_year'));
	});
});

describe('the reopen and finalise routes', () => {
	it('hand each call to the service, with accounts.lock', () => {
		const years = {
			askReopen: vi.fn((...args: unknown[]) => ['askReopen', ...args]),
			answerReopen: vi.fn((...args: unknown[]) => ['answerReopen', ...args]),
			finalise: vi.fn((...args: unknown[]) => ['finalise', ...args]),
		};
		const c = new YearCloseController(years as never);
		const answer = { requestId: 'yrr_1', approve: true, reason: '' };
		const final = { basis: 'audited', on: '2027-05-20', reference: null } as const;
		expect([
			c.askReopen(YEAR, { reason }, ca),
			c.answerReopen(YEAR, answer, ca),
			c.finalise(YEAR, final, ca),
		]).toEqual([
			['askReopen', YEAR, { reason }, ca],
			['answerReopen', YEAR, answer, ca],
			['finalise', YEAR, final, ca],
		]);
		for (const method of ['askReopen', 'answerReopen', 'finalise'] as const)
			expect(new Reflector().get(PERMISSIONS_KEY, YearCloseController.prototype[method])).toEqual([
				'accounts.lock',
			]);
	});
});
