import { Inject, Injectable, Logger } from '@nestjs/common';
import type { JobsPausedNotice } from '@saha-textile/contracts';
import type { SiteSettingsRepository } from '@saha-textile/core-domain';

import { SITE_SETTINGS_REPOSITORY } from '../infra/tokens';

const KEY = 'ops.jobsPaused';
/** How long one reading of MongoDB answers every admin's poll on this API (the other API sees a change this late). */
export const JOBS_PAUSED_REREAD_MS = 5_000;

const iso = (ms: number) => new Date(ms).toISOString();

/** The notice at `now`: paused while its until time is ahead, nothing once it has passed. */
function noticeAt(until: number | null, now: number): JobsPausedNotice {
	return until !== null && until > now
		? { pausedUntil: iso(until), secondsLeft: Math.ceil((until - now) / 1000) }
		: { pausedUntil: null, secondsLeft: 0 };
}

/**
 * The "background jobs paused" notice (round-7 brief part F): set and cleared by the Release Console through the
 * operations address while a Redis move holds the worker's queues, read by every admin page. Kept in MongoDB (the
 * `ops.jobsPaused` site setting, so both API containers answer alike) and in this API's memory, so a poll costs no
 * database read most of the time; never in Redis, which is what moves. It ends by itself at its until time.
 */
@Injectable()
export class JobsPausedService {
	private readonly log = new Logger('JobsPaused');
	/** The until time as this API last knew it (null: not paused), and when that was read or written; never yet. */
	private held: { until: number | null; at: number } = { until: null, at: Number.NEGATIVE_INFINITY };
	private reading: Promise<void> | null = null;
	/** Counts this API's own writes, so a reading that started before one cannot undo it. */
	private writes = 0;

	constructor(@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository) {}

	/** Puts the notice up for `seconds` from now (a second call moves the until time). */
	async pause(seconds: number, now = Date.now()): Promise<JobsPausedNotice> {
		const until = now + seconds * 1000;
		await this.settings.set(KEY, { pausedUntil: iso(until), changedAt: iso(now) });
		this.writes += 1;
		this.held = { until, at: now };
		this.log.log(`Background jobs paused until ${iso(until)}: the admin shows its banner.`);
		return noticeAt(until, now);
	}

	/** Takes the notice down: the queues run again. */
	async resume(now = Date.now()): Promise<JobsPausedNotice> {
		await this.settings.set(KEY, { pausedUntil: null, changedAt: iso(now) });
		this.writes += 1;
		this.held = { until: null, at: now };
		this.log.log('Background jobs resumed: the admin banner is gone.');
		return noticeAt(null, now);
	}

	/** The notice now, read from MongoDB at most every few seconds; concurrent polls share one reading. */
	async read(now = Date.now()): Promise<JobsPausedNotice> {
		if (now - this.held.at >= JOBS_PAUSED_REREAD_MS) {
			this.reading ??= this.load(now).finally(() => (this.reading = null));
			await this.reading;
		}
		return noticeAt(this.held.until, now);
	}

	private async load(now: number): Promise<void> {
		const writes = this.writes;
		let until: number | null;
		try {
			const stored = await this.settings.get(KEY);
			until = stored?.pausedUntil ? Date.parse(stored.pausedUntil) : null;
		} catch {
			// MongoDB did not answer: keep what this API knew (nothing, if it never read), and ask again next time.
			until = this.held.until;
		}
		if (writes === this.writes) this.held = { until, at: now };
	}
}
