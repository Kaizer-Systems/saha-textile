import { randomUUID } from 'node:crypto';

import { AuditLog, IsoDate, type PeriodLock } from '@saha-textile/contracts';
import {
	addDays,
	closedFromMonth,
	closeUpToPlan,
	istDay,
	monthEnd,
	monthOf,
	monthPlus,
} from '@saha-textile/core-domain';

import { InventorySettingsModel } from '../models/purchasing.model';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoAuditLogRepository } from '../repositories/governance.repository';
import { MongoGeneralLedgerRepository, MongoPeriodLockRepository } from '../repositories/ledger.repository';
import { MongoTransactionManager } from '../transaction-manager';

/** What each lock says as its reason on Accounts › Periods and locks. */
const REASON = 'Books closed up to, in Settings › Purchases and stock';

/** The last month's end a day closes: its own, when it is one, else the month's before; never past the last month over. */
function monthsEndOf(day: string, today: string): string {
	const over = addDays(`${monthOf(today)}-01`, -1);
	const end = monthEnd(day) === day ? day : monthEnd(monthPlus(monthOf(day), -1));
	return end < over ? end : over;
}

/**
 * "Books closed up to" (Settings › Purchases and stock) was a day of its own that only the purchase screens looked at.
 * It reads and sets the month locks of purchases and stock now, so a day already saved becomes those locks. A day
 * inside a month closes the months before it, and the days of its own month are named, since a lock holds whole months.
 * The saved day stays where it is, for a rollback. A lock that stands is left alone, so a second run changes nothing.
 */
export async function closedDayToMonthLocks(clock: () => Date = () => new Date()): Promise<string> {
	const stored = IsoDate.safeParse(
		(await InventorySettingsModel.findById('inventory').lean<{ booksClosedUpTo?: unknown }>().exec())
			?.booksClosedUpTo,
	);
	if (!stored.success) return 'no day was saved in "Books closed up to"';
	const now = clock();
	const today = istDay(now);
	const periods = new MongoPeriodLockRepository();
	const [locks, profile, posted] = await Promise.all([
		periods.list(),
		new MongoCompanyRepository().getProfile(),
		new MongoGeneralLedgerRepository().postedDays(),
	]);
	const first = closedFromMonth({
		booksStartOn: profile?.booksStartOn ?? null,
		oldestEntryOn: posted.map((days) => days.first).sort()[0] ?? null,
		locks,
	});
	const to = monthsEndOf(stored.data, today);
	const at = now.toISOString();
	const rows: PeriodLock[] = closeUpToPlan({ locks, first, from: null, to, today }).flatMap(({ part, months }) =>
		months.map((month) => ({ month, part, state: 'locked', reason: REASON, by: null, at, reopenedOn: null })),
	);
	const before = new Map(locks.map((lock) => [`${lock.month}:${lock.part}`, lock]));
	const stood = new Map(
		rows.map(({ month, part }) => [`${month}:${part}`, before.get(`${month}:${part}`)?.at ?? null]),
	);
	if (rows.length)
		await new MongoTransactionManager().withTransaction(async (context) => {
			await periods.save(rows, stood, context);
			await new MongoAuditLogRepository().append(
				AuditLog.parse({
					id: `aud_${randomUUID()}`,
					audience: 'system',
					action: 'accounts.period.lock',
					entityType: 'periodLock',
					severity: 'info',
					retentionTier: 'books',
					diffs: rows.map(({ month, part }) => ({
						field: `${month}:${part}`,
						before: before.get(`${month}:${part}`)?.state ?? 'open',
						after: 'locked',
					})),
					metadata: { reason: REASON, storedDay: stored.data, closedUpTo: to },
					createdAt: at,
				}),
				context,
			);
		});
	const locked = rows.length
		? `${rows.length} month locks set for purchases and stock, up to ${to}`
		: 'purchases and stock were locked up to there already, or hold nothing that old';
	return stored.data > to
		? `${locked}. ${addDays(to, 1)} to ${stored.data} are open: a lock holds whole months, so lock that month on Accounts › Periods and locks once it is over`
		: locked;
}
