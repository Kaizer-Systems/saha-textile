import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleInit,
} from '@nestjs/common';
import type {
	RecurringEntry,
	RecurringEntryEdit,
	RecurringEntryWrite,
	RecurringMissedDay,
} from '@saha-textile/contracts';
import {
	dayAfter,
	daysMissed,
	firstOnOrAfter,
	istDay,
	nextAfter,
	nextDayToMake,
	type RecurringEntryRepository,
	type TransactionContext,
	type TransactionManagerPort,
	withDaysMissed,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { defineJob, ScheduledJobs } from '../infra/cluster';
import {
	changedFields,
	NO_SETTINGS_LOG,
	type SavedSetting,
	type SettingsLine,
	SettingsLog,
	type SettingsSteps,
} from '../infra/settings-log';
import { RECURRING_ENTRY_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { addingOnce } from '../common/once/adding-once';

/** How often the job looks for entries due (it makes each one once). */
export const RECURRING_SWEEP_MS = 60 * 60_000;
/** The job's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const RECURRING_LEASE_MS = 10 * 60_000;

/** The later of two days; the one there is, when there is only one. */
const laterOf = (one: string | null, other: string): string => (one && one > other ? one : other);

/** A save of an entry, as the audit trail names it. */
const entryLine = (action: string, principal: AuthenticatedPrincipal | undefined): SettingsLine => ({
	action,
	entityType: 'recurringEntry',
	by: principal?.userId ?? null,
	retentionTier: 'books',
});

/** What a save changed on an entry: null before is a new one, null after one that was taken out. */
const changeOf = <T>(result: T, before: RecurringEntry | null, after: RecurringEntry | null): SavedSetting<T> => ({
	result,
	entityId: (after ?? before)?.id,
	metadata: { what: (after ?? before)?.what },
	diffs: changedFields(before, after),
});

/** A save the store refused, in the words the page has for it: the entry was changed, or the day answered, meanwhile. */
const sayRefused = (error: unknown): never => {
	const reason = error instanceof Error ? error.message : '';
	if (reason === 'duplicate_draft_key') throw new ConflictException(accountsRefusal('recurring_day_answered'));
	if (reason === 'recurring_entry_changed') throw new ConflictException(accountsRefusal(reason));
	throw error;
};

/**
 * Rent and recurring entries (accounts brief R5): each makes a voucher draft on its day (a day of the month, or month
 * end), for someone to check, fill any amount left at nothing, and post; a journal can undo itself the next day.
 * The job runs hourly and makes every draft that has come due, each once, moving the entry to its next day.
 *
 * Once per day with any number of API copies: the job (`recurring-entries`) runs in one copy at a time under a
 * lease, and even when two runs meet, the draft and the entry's move to its next day are saved in one transaction,
 * the entry's save checks its version, and the draft carries the key `recurring:<entryId>:<day>`, unique in the store.
 * Two runs at once leave one draft; a run that stops half-way leaves nothing to repeat.
 *
 * Several days due at once (the server was off): each round makes the draft of the oldest day still due and moves the
 * entry on by one day, so every day gets its own draft, dated that day, one round after another. A day an entry is
 * moved past without its draft (it was changed while days were due) is kept on the entry as missed: a person makes its
 * draft on the page, or says it isn't needed.
 */
@Injectable()
export class RecurringService implements OnModuleInit {
	private readonly logger = new Logger('RecurringEntries');

	constructor(
		@Inject(RECURRING_ENTRY_REPOSITORY) private readonly entries: RecurringEntryRepository,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'saveDraft'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly jobs: ScheduledJobs,
		/** The date rules: when an entry starts and ends. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	onModuleInit(): void {
		this.jobs.register(
			defineJob({
				name: 'recurring-entries',
				every: RECURRING_SWEEP_MS,
				leaseMs: RECURRING_LEASE_MS,
				run: async ({ signal }) => {
					const made = await this.makeDue(new Date(), signal);
					return made ? `${made} ${made === 1 ? 'draft' : 'drafts'} made` : undefined;
				},
			}),
		);
	}

	list(): Promise<RecurringEntry[]> {
		return this.entries.list();
	}

	/** An entry starts today or later and ends on or after its start; a day already saved stays. */
	private async check(
		write: RecurringEntryWrite,
		saved: Pick<RecurringEntry, 'startOn' | 'endOn'> | null,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (write.endOn && write.endOn < write.startOn)
			throw new BadRequestException(accountsRefusal('recurring_ends_before_start'));
		await checkDay(this.dates, 'recurring.startOn', write.startOn, principal, {
			now,
			saved: saved?.startOn,
			path: 'startOn',
		});
		if (write.endOn)
			await checkDay(this.dates, 'recurring.endOn', write.endOn, principal, {
				now,
				saved: saved?.endOn,
				record: { start: write.startOn },
				path: 'endOn',
			});
	}

	async create(write: RecurringEntryWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await this.check(write, null, principal, now);
		const entry: RecurringEntry = {
			...write,
			id: `rec_${randomUUID()}`,
			nextOn: firstOnOrAfter(write.every, write.day, write.startOn),
			lastMadeOn: null,
			lastDraftId: null,
			missedOn: [],
			createdBy: principal?.userId ?? null,
			createdAt: now.toISOString(),
			updatedAt: now.toISOString(),
			version: 0,
		};
		return addingOnce(
			this.tx,
			'recurringEntry',
			() =>
				this.log.step(entryLine('accounts.recurring.add', principal), async (context) => {
					await this.entries.insert(entry, context);
					return changeOf(entry, null, entry);
				}),
			({ id, what }) => ({ id, number: what }),
		);
	}

	async get(id: string, context?: TransactionContext): Promise<RecurringEntry> {
		const entry = await this.entries.get(id, context);
		if (!entry) throw new NotFoundException(accountsRefusal('recurring_entry_not_found'));
		return entry;
	}

	/**
	 * A change picks the next day again, from the later of today and the start and never a day whose draft was made. The
	 * days that were due under the entry as it stood, and have no draft, are kept as missed.
	 */
	async update(
		id: string,
		edit: RecurringEntryEdit,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<RecurringEntry> {
		const { version, ...write } = edit;
		await this.check(write, await this.get(id), principal, now);
		const today = istDay(now);
		return this.log
			.step(entryLine('accounts.recurring.change', principal), async (context) => {
				const current = await this.get(id, context);
				const saved = await this.entries.save(
					{
						...current,
						...write,
						nextOn: nextDayToMake({ ...write, lastMadeOn: current.lastMadeOn }, today),
						missedOn: withDaysMissed(current, daysMissed(current, today)),
						updatedAt: now.toISOString(),
					},
					version,
					context,
				);
				return changeOf(saved, current, saved);
			})
			.catch(sayRefused);
	}

	/** Takes an entry out of the list; the drafts it made stay. */
	remove(id: string, principal?: AuthenticatedPrincipal): Promise<void> {
		return this.log.step(entryLine('accounts.recurring.delete', principal), async (context) => {
			const entry = await this.get(id, context);
			await this.entries.remove(id, context);
			return changeOf(undefined, entry, null);
		});
	}

	/** One day's draft and the entry saved with it, in one transaction; the draft's key makes it once. */
	private draftOf(
		entry: RecurringEntry,
		day: string,
		next: RecurringEntry,
		version: number,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<RecurringEntry> {
		return this.tx.withTransaction(async (context: TransactionContext) => {
			const draft = await this.ledger.saveDraft(
				null,
				{
					kind: entry.kind,
					date: day,
					narration: entry.party ? `${entry.what} · ${entry.party}` : entry.what,
					lines: entry.lines,
					reverseOn: entry.reverseNextDay ? dayAfter(day) : null,
					attachments: [],
					expectedUpdatedAt: null,
				},
				principal,
				{ key: `recurring:${entry.id}:${day}`, context },
			);
			return this.entries.save({ ...next, lastDraftId: draft.id }, version, context);
		});
	}

	/**
	 * A day that was missed: a person makes its draft, dated that day, or lets it go. Two presses make one draft: the
	 * second finds the entry changed, or the day answered.
	 */
	async answerMissed(
		id: string,
		{ day, make, version }: RecurringMissedDay,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<RecurringEntry> {
		return this.log
			.step(entryLine('accounts.recurring.missed', principal), async (context) => {
				const entry = await this.get(id, context);
				if (!entry.missedOn.includes(day))
					throw new ConflictException(accountsRefusal('recurring_day_answered'));
				const next: RecurringEntry = {
					...entry,
					missedOn: entry.missedOn.filter((missed) => missed !== day),
					updatedAt: now.toISOString(),
				};
				const made = { ...next, lastMadeOn: laterOf(entry.lastMadeOn, day) };
				const saved = make
					? await this.draftOf(entry, day, made, version, principal)
					: await this.entries.save(next, version, context);
				return changeOf(saved, entry, saved);
			})
			.catch(sayRefused);
	}

	/**
	 * The entry stands on a day whose draft is there already: it goes on to the day after. An entry another copy has
	 * moved meanwhile is left as that copy saved it.
	 */
	private async movePast(id: string, day: string, now: Date): Promise<void> {
		const entry = await this.entries.get(id);
		if (!entry || entry.nextOn !== day) return;
		await this.entries.save(
			{
				...entry,
				lastMadeOn: laterOf(entry.lastMadeOn, day),
				nextOn: nextAfter(entry.every, entry.day, day),
				updatedAt: now.toISOString(),
			},
			entry.version,
		);
	}

	/**
	 * One pass: a draft for every active entry due by today (within its end), each moved to its next day, until the
	 * job is told to stop.
	 */
	async makeDue(now = new Date(), signal?: AbortSignal): Promise<number> {
		const today = istDay(now);
		let made = 0;
		for (const entry of await this.entries.list()) {
			if (signal?.aborted) break;
			if (!entry.active || entry.nextOn > today || (entry.endOn && entry.nextOn > entry.endOn)) continue;
			const day = entry.nextOn;
			try {
				await this.draftOf(
					entry,
					day,
					{
						...entry,
						lastMadeOn: day,
						nextOn: nextAfter(entry.every, entry.day, day),
						updatedAt: now.toISOString(),
					},
					entry.version,
					undefined,
				);
				made += 1;
			} catch (error) {
				const reason = error instanceof Error ? error.message : 'unknown';
				if (reason === 'duplicate_draft_key' || reason === 'recurring_entry_changed') {
					// Another copy made this day's draft first, or someone changed the entry meanwhile: nothing was saved
					// here, and the entry as stored decides the next run.
					this.logger.log(`Recurring entry ${entry.id} was already handled for ${day} (${reason}).`);
					if (reason === 'duplicate_draft_key')
						await this.movePast(entry.id, day, now).catch((moved: unknown) =>
							// The next round moves it.
							this.logger.log(`Recurring entry ${entry.id} did not move past ${day}: ${String(moved)}`),
						);
					continue;
				}
				this.logger.warn(`Recurring entry ${entry.id} could not make its draft: ${reason}`);
			}
		}
		return made;
	}
}
