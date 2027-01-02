import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { AuditLog, RecurringEntry, RecurringEntryWrite } from '@saha-textile/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RECURRING_SWEEP_MS, RecurringService } from '../src/assets/recurring.service';
import { SettingsLog } from '../src/infra/settings-log';
import { dayChecks, dayRefusal } from './day-checks';
import { clusterHarness } from './cluster-harness';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('recurring_problem_');

/** Rent and recurring entries (accounts brief R5): a voucher draft made on each one's day, once. */

const at = '2026-11-27T20:00:00.000Z';
/** 01:30 on 28 November in India. */
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });

const write = (over: Partial<RecurringEntryWrite> = {}): RecurringEntryWrite => ({
	what: 'Shop rent',
	party: 'Bose Properties',
	kind: 'journal',
	every: 'monthDay',
	day: 5,
	lines: [{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 0, creditPaise: 0, narration: '' }],
	reverseNextDay: false,
	startOn: '2026-11-10',
	endOn: null,
	active: true,
	...over,
});
const entry = (id: string, over: Partial<RecurringEntry> = {}): RecurringEntry => ({
	...write(),
	id,
	nextOn: '2026-11-05',
	lastMadeOn: null,
	lastDraftId: null,
	missedOn: [],
	createdBy: 'adm_acc',
	createdAt: at,
	updatedAt: at,
	version: 2,
	...over,
});

function build(options: { entries?: RecurringEntry[]; saveFails?: unknown } = {}) {
	const store = new Map((options.entries ?? []).map((e) => [e.id, e]));
	const repo = {
		list: async () => [...store.values()],
		get: async (id: string) => store.get(id) ?? null,
		insert: vi.fn(async (next: RecurringEntry) => void store.set(next.id, next)),
		save: vi.fn(async (next: RecurringEntry, expectedVersion: number, _context?: unknown) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			if (store.get(next.id)?.version !== expectedVersion) throw new Error('recurring_entry_changed');
			const saved = { ...next, version: expectedVersion + 1 };
			store.set(next.id, saved);
			return saved;
		}),
		remove: vi.fn(async (id: string) => store.delete(id)),
	};
	let drafts = 0;
	/** Draft keys in the store; a transaction that throws takes back the ones it added. */
	const keys = new Set<string>();
	const tx = {
		withTransaction: vi.fn(async <T>(work: (context: { added: string[] }) => Promise<T>) => {
			const context = { added: [] as string[] };
			try {
				return await work(context);
			} catch (error) {
				context.added.forEach((key) => keys.delete(key));
				throw error;
			}
		}),
	};
	const ledger = {
		saveDraft: vi.fn(
			async (
				_id: null,
				draft: { narration: string },
				_principal: undefined,
				options: { key: string; context: { added: string[] } },
			) => {
				if (draft.narration.startsWith('Broken')) throw new Error('books locked');
				if (draft.narration.startsWith('Odd')) throw 'not an error';
				if (keys.has(options.key)) throw new Error('duplicate_draft_key');
				keys.add(options.key);
				options.context.added.push(options.key);
				await Promise.resolve();
				return { id: `vd_${++drafts}` };
			},
		),
	};
	const append = vi.fn(async (line: AuditLog, _context?: unknown) => line);
	let copies = 0;
	let cluster = clusterHarness();
	/** One API copy: its own timed-job registry over the shared stores. */
	const make = () => {
		cluster = clusterHarness(`copy-${++copies}`);
		const log = new SettingsLog(tx as never, { append });
		return new RecurringService(repo as never, ledger as never, tx as never, cluster.jobs, dayChecks(), log);
	};
	const service = make();
	/** The lines of the edit log, each as what was done, by whom and to what. */
	const lines = () =>
		append.mock.calls.map(([{ action, actorUserId, entityId, metadata, diffs }]) => ({
			action,
			by: actorUserId,
			entityId,
			metadata,
			fields: diffs.map(({ field }) => field),
		}));
	return { service, make, repo, ledger, store, keys, tx, lines, cluster: () => cluster };
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe('the hourly job', () => {
	it('is the timed job recurring-entries, every hour under its lease, saying how many drafts it made', async () => {
		const { service, cluster } = build();
		service.onModuleInit();
		const { jobs, runs, leases } = cluster();
		expect(jobs.registered()).toEqual(['recurring-entries']);
		const sweep = vi
			.spyOn(service, 'makeDue')
			.mockResolvedValueOnce(3)
			.mockResolvedValueOnce(0)
			.mockResolvedValueOnce(1);
		expect(await jobs.poll('recurring-entries')).toBe('ran');
		expect(sweep).toHaveBeenCalledWith(expect.any(Date), expect.any(AbortSignal));
		expect(runs.rows.at(-1)).toMatchObject({ job: 'recurring-entries', detail: '3 drafts made' });
		const lease = leases.rows.get('recurring-entries');
		expect(lease?.nextRunAt?.getTime()).toBe((lease?.acquiredAt?.getTime() ?? 0) + RECURRING_SWEEP_MS);
		cluster().due('recurring-entries');
		expect(await jobs.poll('recurring-entries')).toBe('ran');
		expect(runs.rows.at(-1)).toMatchObject({ detail: '' });
		cluster().due('recurring-entries');
		expect(await jobs.poll('recurring-entries')).toBe('ran');
		expect(runs.rows.at(-1)).toMatchObject({ detail: '1 draft made' });
	});

	it('stops between entries when the job is told to stop', async () => {
		const { service, ledger } = build({ entries: [entry('e_due')] });
		const stop = new AbortController();
		stop.abort();
		expect(await service.makeDue(now, stop.signal)).toBe(0);
		expect(ledger.saveDraft).not.toHaveBeenCalled();
	});
});

describe('keeping recurring entries (R5)', () => {
	it('lists them, and adds one due on its first day on or after its start, made by whoever added it', async () => {
		const { service, repo } = build({ entries: [entry('rec_1')] });
		expect((await service.list()).map((e) => e.id)).toEqual(['rec_1']);
		const added = await service.create(
			write({ startOn: '2026-12-01', endOn: '2027-03-31' }),
			{ userId: 'adm_acc', permissions: [] } as never,
			now,
		);
		expect(repo.insert).toHaveBeenCalledWith(added, expect.anything());
		expect(added).toMatchObject({
			what: 'Shop rent',
			nextOn: '2026-12-05',
			lastMadeOn: null,
			lastDraftId: null,
			createdBy: 'adm_acc',
			createdAt: at,
			updatedAt: at,
			version: 0,
		});
		expect(added.id).toMatch(/^rec_/);
		expect((await service.create(write({ startOn: '2026-11-28' }), undefined, now)).createdBy).toBeNull();
	});

	it('starts today or later and within the plan, ends within it too, and keeps a start already saved', async () => {
		const { service, repo } = build({ entries: [entry('rec_1')] });
		const added = (over: Partial<RecurringEntryWrite>) => service.create(write(over), undefined, now);
		await expect(added({ startOn: '2026-11-27' })).rejects.toMatchObject(dayRefusal('date_before_now'));
		await expect(added({ startOn: '2027-11-29' })).rejects.toMatchObject(dayRefusal('date_beyond_horizon'));
		await expect(added({ startOn: '2026-11-28', endOn: '2027-11-29' })).rejects.toMatchObject(
			dayRefusal('date_beyond_horizon'),
		);
		expect(repo.insert).not.toHaveBeenCalled();
		// Its start of 10 November is over: it stays as it is, and can't be put on another day that is over.
		const edited = (over: Partial<RecurringEntryWrite>) =>
			service.update('rec_1', { ...write(over), version: 2 }, undefined, now);
		await expect(edited({ startOn: '2026-11-11' })).rejects.toMatchObject(dayRefusal('date_before_now'));
		expect(repo.save).not.toHaveBeenCalled();
		expect(await edited({ endOn: '2027-11-28' })).toMatchObject({ startOn: '2026-11-10', endOn: '2027-11-28' });
		// An end on a day gone by stops the entry.
		const stopped = { ...write({ endOn: '2026-11-27' }), version: 3 };
		expect(await service.update('rec_1', stopped, undefined, now)).toMatchObject({ endOn: '2026-11-27' });
	});

	it('refuses one that ends before it starts', async () => {
		const refused = build().service.create(write({ endOn: '2026-11-09' }), undefined);
		await expect(refused).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused).rejects.toMatchObject(refusal('recurring_ends_before_start'));
	});

	it('picks the next day again from today or a later start, over the version read', async () => {
		const { service } = build({ entries: [entry('rec_1', { startOn: '2026-01-01' })] });
		const fromToday = await service.update(
			'rec_1',
			{ ...write({ every: 'monthEnd', startOn: '2026-01-01' }), version: 2 },
			undefined,
			now,
		);
		expect(fromToday).toMatchObject({ every: 'monthEnd', nextOn: '2026-11-30', updatedAt: at, version: 3 });
		const fromStart = await service.update(
			'rec_1',
			{ ...write({ startOn: '2027-01-15' }), version: 3 },
			undefined,
			now,
		);
		expect(fromStart).toMatchObject({ nextOn: '2027-02-05', version: 4 });
		const stale = service.update('rec_1', { ...write({ startOn: '2027-01-15' }), version: 2 }, undefined, now);
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('recurring_entry_changed'));
		await expect(
			service.update('rec_1', { ...write({ endOn: '2026-01-01' }), version: 4 }, undefined, now),
		).rejects.toMatchObject(refusal('recurring_ends_before_start'));
		const missing = service.update('rec_9', { ...write(), version: 0 }, undefined, now);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('recurring_entry_not_found'));
	});

	it('goes on to the next month when the entry is edited on the day its draft was made', async () => {
		const day = new Date('2026-12-05T06:00:00.000Z');
		const { service, ledger, store } = build({ entries: [entry('rec_1', { nextOn: '2026-12-05' })] });
		expect(await service.makeDue(day)).toBe(1);
		// The same day the amount is corrected: December's draft exists, so January's day comes next.
		const edited = await service.update('rec_1', { ...write({ day: 5 }), version: 3 }, undefined, day);
		expect(edited).toMatchObject({ lastMadeOn: '2026-12-05', nextOn: '2027-01-05', missedOn: [] });
		expect(await service.makeDue(new Date('2026-12-31T06:00:00.000Z'))).toBe(0);
		expect(await service.makeDue(new Date('2027-01-05T06:00:00.000Z'))).toBe(1);
		expect(ledger.saveDraft.mock.calls.map((call) => call[3].key)).toEqual([
			'recurring:rec_1:2026-12-05',
			'recurring:rec_1:2027-01-05',
		]);
		expect(store.get('rec_1')).toMatchObject({ lastMadeOn: '2027-01-05', nextOn: '2027-02-05' });
	});

	it('keeps the days an edit went past without their draft, and a person makes each one or lets it go', async () => {
		const day = new Date('2027-02-07T06:00:00.000Z');
		// The server was off from December: 5 December, 5 January and 5 February are due.
		const { service, ledger, store } = build({
			entries: [entry('rec_1', { nextOn: '2026-12-05', lastMadeOn: '2026-11-05' })],
		});
		const edited = await service.update('rec_1', { ...write(), version: 2 }, undefined, day);
		expect(edited).toMatchObject({
			nextOn: '2027-03-05',
			missedOn: ['2026-12-05', '2027-01-05', '2027-02-05'],
			version: 3,
		});
		const accountant = { userId: 'adm_acc', permissions: [] } as never;
		const press = { day: '2026-12-05', make: true, version: 3 };
		const presses = await Promise.allSettled([
			service.answerMissed('rec_1', press, accountant, day),
			service.answerMissed('rec_1', press, accountant, day),
		]);
		expect(presses.map((p) => p.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(ledger.saveDraft.mock.calls[0]?.[1]).toMatchObject({ date: '2026-12-05' });
		expect(store.get('rec_1')).toMatchObject({
			lastMadeOn: '2026-12-05',
			lastDraftId: 'vd_1',
			nextOn: '2027-03-05',
			missedOn: ['2027-01-05', '2027-02-05'],
			version: 4,
		});
		// Once answered, the same press says so.
		await expect(service.answerMissed('rec_1', { ...press, version: 4 }, accountant, day)).rejects.toMatchObject(
			refusal('recurring_day_answered'),
		);
		await service.answerMissed('rec_1', { day: '2027-01-05', make: false, version: 4 }, accountant, day);
		expect(store.get('rec_1')).toMatchObject({ missedOn: ['2027-02-05'], lastDraftId: 'vd_1', version: 5 });
	});

	it('keeps the later day a draft was made for, and says why a missed day could not be made', async () => {
		const missed = entry('rec_1', { nextOn: '2027-03-05', lastMadeOn: '2027-02-05', missedOn: ['2026-12-05'] });
		const press = { day: '2026-12-05', make: true, version: 2 };
		const made = build({ entries: [missed] });
		expect(await made.service.answerMissed('rec_1', press, undefined, now)).toMatchObject({
			lastMadeOn: '2027-02-05',
			missedOn: [],
		});
		const told = (saveFails: unknown) =>
			build({ entries: [missed], saveFails }).service.answerMissed('rec_1', press, undefined, now);
		await expect(told(new Error('recurring_entry_changed'))).rejects.toMatchObject({
			...refusal('recurring_entry_changed'),
			status: 409,
		});
		const diskFull = new Error('disk full');
		await expect(told(diskFull)).rejects.toBe(diskFull);
		await expect(told('closed')).rejects.toBe('closed');
	});

	it('passes on any other failure to save a change', async () => {
		const diskFull = new Error('disk full');
		await expect(
			build({ entries: [entry('rec_1')], saveFails: diskFull }).service.update(
				'rec_1',
				{ ...write(), version: 2 },
				undefined,
				now,
			),
		).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(
			build({ entries: [entry('rec_1')], saveFails: odd }).service.update(
				'rec_1',
				{ ...write(), version: 2 },
				undefined,
				now,
			),
		).rejects.toBe(odd);
	});

	it('removes one, and refuses one that isn’t there', async () => {
		const { service, repo } = build({ entries: [entry('rec_1')] });
		await service.remove('rec_1');
		expect(repo.remove).toHaveBeenCalledWith('rec_1', expect.anything());
		await expect(service.remove('rec_1')).rejects.toMatchObject(refusal('recurring_entry_not_found'));
	});

	it('says in the edit log who added, changed, answered and removed one, and what it changed', async () => {
		const { service, store, lines } = build();
		const accountant = { userId: 'adm_acc', permissions: [] } as never;
		const { id } = await service.create(write({ startOn: '2026-11-28' }), accountant, now);
		const missed = { missedOn: ['2026-11-05'] };
		store.set(id, { ...(store.get(id) as RecurringEntry), ...missed });
		await service.update(id, { ...write({ startOn: '2026-11-28', day: 6 }), version: 0 }, accountant, now);
		await service.answerMissed(id, { day: '2026-11-05', make: false, version: 1 }, accountant, now);
		await service.remove(id, accountant);
		const about = { by: 'adm_acc', entityId: id, metadata: { what: 'Shop rent' } };
		expect(lines()).toEqual([
			{ ...about, action: 'accounts.recurring.add', fields: expect.arrayContaining(['what', 'day', 'lines']) },
			{ ...about, action: 'accounts.recurring.change', fields: ['day', 'nextOn'] },
			{ ...about, action: 'accounts.recurring.missed', fields: ['missedOn'] },
			{ ...about, action: 'accounts.recurring.delete', fields: expect.arrayContaining(['what', 'day', 'lines']) },
		]);
		// One saved as it was says nothing.
		const same = build({ entries: [entry('rec_1', { nextOn: '2026-12-05' })] });
		await same.service.update('rec_1', { ...write(), version: 2 }, undefined, now);
		expect(same.lines()).toEqual([]);
	});
});

describe('making the drafts that have come due (R5)', () => {
	it('makes a draft for each active entry due by today in India and within its end, moving each to its next day', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { service, ledger, store, repo } = build({
			entries: [
				entry('e_due'),
				// Month-end accrual undone the next morning, with no party; due and within its end.
				entry('e_reverse', {
					what: 'Electricity accrued',
					party: '',
					every: 'monthEnd',
					nextOn: '2026-10-31',
					endOn: '2026-12-31',
					reverseNextDay: true,
				}),
				entry('e_paused', { active: false }),
				entry('e_later', { nextOn: '2026-12-05' }),
				entry('e_ended', { endOn: '2026-10-31' }),
				entry('e_broken', { what: 'Broken entry' }),
				entry('e_odd', { what: 'Odd entry' }),
			],
		});
		expect(await service.makeDue(now)).toBe(2);
		expect(ledger.saveDraft.mock.calls.slice(0, 2)).toEqual([
			[
				null,
				{
					kind: 'journal',
					date: '2026-11-05',
					narration: 'Shop rent · Bose Properties',
					lines: write().lines,
					reverseOn: null,
					attachments: [],
					expectedUpdatedAt: null,
				},
				undefined,
				{ key: 'recurring:e_due:2026-11-05', context: expect.anything() },
			],
			[
				null,
				expect.objectContaining({
					date: '2026-10-31',
					narration: 'Electricity accrued',
					reverseOn: '2026-11-01',
				}),
				undefined,
				{ key: 'recurring:e_reverse:2026-10-31', context: expect.anything() },
			],
		]);
		// The draft and the entry's move were saved in one transaction each, and the entry's save joined it.
		expect(repo.save.mock.calls[0]?.[2]).toBe(ledger.saveDraft.mock.calls[0]?.[3].context);
		expect(store.get('e_due')).toMatchObject({
			lastMadeOn: '2026-11-05',
			lastDraftId: 'vd_1',
			nextOn: '2026-12-05',
			updatedAt: at,
			version: 3,
		});
		expect(store.get('e_reverse')).toMatchObject({
			lastMadeOn: '2026-10-31',
			lastDraftId: 'vd_2',
			nextOn: '2026-11-30',
		});
		expect(store.get('e_paused')?.version).toBe(2);
		expect(warn.mock.calls.map(([message]) => message)).toEqual([
			'Recurring entry e_broken could not make its draft: books locked',
			'Recurring entry e_odd could not make its draft: unknown',
		]);
		expect(await build().service.makeDue()).toBe(0);
	});

	it('makes one draft when two API copies run the job at the same moment', async () => {
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { service, make, ledger, store, keys } = build({ entries: [entry('e_due')] });
		const [first, second] = await Promise.all([service.makeDue(now), make().makeDue(now)]);
		expect(first + second).toBe(1);
		expect([...keys]).toEqual(['recurring:e_due:2026-11-05']);
		expect(ledger.saveDraft).toHaveBeenCalledTimes(2);
		expect(store.get('e_due')).toMatchObject({ lastDraftId: 'vd_1', nextOn: '2026-12-05', version: 3 });
		expect(log.mock.calls.map(([message]) => message)).toEqual([
			'Recurring entry e_due was already handled for 2026-11-05 (duplicate_draft_key).',
		]);
		expect(warn).not.toHaveBeenCalled();
	});

	it('goes past a day whose draft is there already, and never stands on it', async () => {
		vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const { service, ledger, store, keys } = build({
			entries: [entry('rec_1', { nextOn: '2026-11-05', lastMadeOn: '2026-11-05', lastDraftId: 'vd_0' })],
		});
		keys.add('recurring:rec_1:2026-11-05');
		expect(await service.makeDue(now)).toBe(0);
		expect(store.get('rec_1')).toMatchObject({
			nextOn: '2026-12-05',
			lastMadeOn: '2026-11-05',
			lastDraftId: 'vd_0',
			version: 3,
		});
		expect(await service.makeDue(new Date('2026-12-05T06:00:00.000Z'))).toBe(1);
		expect(ledger.saveDraft.mock.calls.at(-1)?.[3].key).toBe('recurring:rec_1:2026-12-05');
	});

	it('keeps the later day made when it goes past one, and leaves the move to the next round when it can’t be saved', async () => {
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const stands = entry('rec_1', { nextOn: '2026-11-05', lastMadeOn: '2026-11-20' });
		const past = build({ entries: [stands] });
		past.keys.add('recurring:rec_1:2026-11-05');
		await past.service.makeDue(now);
		expect(past.store.get('rec_1')).toMatchObject({ nextOn: '2026-12-05', lastMadeOn: '2026-11-20' });
		const stuck = build({ entries: [stands], saveFails: new Error('disk full') });
		stuck.keys.add('recurring:rec_1:2026-11-05');
		expect(await stuck.service.makeDue(now)).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe('Recurring entry rec_1 did not move past 2026-11-05: Error: disk full');
	});

	it('makes one draft a round when several days are due, the oldest first, until it has caught up', async () => {
		const { service, ledger } = build({ entries: [entry('rec_1', { nextOn: '2026-12-05' })] });
		const back = new Date('2027-02-07T06:00:00.000Z');
		expect([await service.makeDue(back), await service.makeDue(back), await service.makeDue(back)]).toEqual([
			1, 1, 1,
		]);
		expect(await service.makeDue(back)).toBe(0);
		expect(ledger.saveDraft.mock.calls.map((call) => (call[1] as never as { date: string }).date)).toEqual([
			'2026-12-05',
			'2027-01-05',
			'2027-02-05',
		]);
	});

	it('takes the draft back when the entry changed meanwhile, so the next run makes it from the entry as saved', async () => {
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const { service, store, keys, repo } = build({ entries: [entry('e_due')] });
		repo.save.mockImplementationOnce(async () => {
			throw new Error('recurring_entry_changed');
		});
		expect(await service.makeDue(now)).toBe(0);
		expect(keys.size).toBe(0);
		expect(store.get('e_due')?.version).toBe(2);
		expect(log).toHaveBeenCalledWith(
			'Recurring entry e_due was already handled for 2026-11-05 (recurring_entry_changed).',
		);
		expect(await service.makeDue(now)).toBe(1);
		expect([...keys]).toEqual(['recurring:e_due:2026-11-05']);
	});
});
