import type { RecurringEntry } from '@saha-textile/contracts';
import { daysMissed, istDay, nextDayToMake, withDaysMissed } from '@saha-textile/core-domain';

import { MongoRecurringEntryRepository } from '../repositories/fixed-asset.repository';

const nameOf = (entry: RecurringEntry) => (entry.party ? `${entry.what} · ${entry.party}` : entry.what);

/**
 * Migration 0113 (review R5-05). An entry changed on the day its draft was made was put back on that same day; the
 * draft was there already, so every round refused it and the entry made nothing from then on. Such an entry stands on a
 * day no later than the last one it made a draft for.
 *
 * Each is moved to its next day still to come, today included. The days that went by meanwhile are kept on the entry as
 * missed, so that a person makes each draft on the page or says it isn't needed: this step makes no draft. A paused
 * entry is moved and misses no day.
 *
 * Safe to run twice: an entry moved on is ahead of its last draft, and is left alone.
 */
export async function moveStuckRecurringEntriesOn(now = new Date()): Promise<string> {
	const entries = new MongoRecurringEntryRepository();
	const today = istDay(now);
	const moved: string[] = [];
	for (const entry of await entries.list()) {
		if (!entry.lastMadeOn || entry.nextOn > entry.lastMadeOn) continue;
		const missed = daysMissed(entry, today);
		const nextOn = nextDayToMake(entry, today);
		await entries.save(
			{ ...entry, nextOn, missedOn: withDaysMissed(entry, missed), updatedAt: now.toISOString() },
			entry.version,
		);
		moved.push(
			`${nameOf(entry)}: next on ${nextOn}${missed.length ? `, no draft was made for ${missed.join(', ')}` : ''}`,
		);
	}
	if (!moved.length) return 'every recurring entry is ahead of its last draft';
	return `${moved.length} recurring ${moved.length === 1 ? 'entry' : 'entries'} moved on: ${moved.join('; ')}. FOR A PERSON: the days missed are listed on Accounts › Rent and recurring entries, each to be made or let go`;
}
