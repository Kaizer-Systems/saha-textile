import type { MessageOutboxStatus } from '@saha-textile/contracts';
import type { WaitingMessage } from '@saha-textile/core-domain';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type JobDefinition, ScheduledJobs } from '../src/infra/cluster';
import {
	sendAndTell,
	WaitingMessages,
	type WaitingMessageOutcome,
	withoutWaiting,
} from '../src/infra/waiting-messages';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

const message = (id: string, over: Partial<WaitingMessage> = {}): WaitingMessage => ({
	id,
	kind: 'order',
	recordId: 'ord_1',
	about: { template: 'order_confirmed' },
	...over,
});
const step = {} as never;

describe('messages that follow a change', () => {
	let made: ReturnType<typeof waitingMessagesInMemory>;
	let told: string[];
	let outcome: WaitingMessageOutcome | Error | string;

	beforeEach(() => {
		made = waitingMessagesInMemory();
		told = [];
		outcome = 'done';
		made.service.onSend('order', async ({ id }) => {
			told.push(id);
			if (typeof outcome !== 'string' || outcome === 'broken') throw outcome;
			return outcome as WaitingMessageOutcome;
		});
		vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});
	/** The time the copies hold their messages passes. */
	const holdsLapse = () => {
		for (const row of made.rows.values()) row.heldUntil = 0;
	};
	const round = () => made.service.round(wholeRound);

	it('sends one right after its step and takes it off', async () => {
		await made.service.keep(message('m1'), step);
		expect(made.rows.size).toBe(1);
		await made.service.send(message('m1'));
		expect([told, made.rows.size]).toEqual([['m1'], 0]);
	});

	it('takes off one its own service has sent, and leaves it for the round when the database is away', async () => {
		await made.service.keep(message('m1'), step);
		const remove = vi.spyOn(made.repository, 'remove');
		remove.mockRejectedValueOnce(new Error('away')).mockRejectedValueOnce('away');
		await made.service.done('m1');
		await made.service.done('m1');
		expect(made.rows.size).toBe(1);
		await made.service.done('m1');
		expect(made.rows.size).toBe(0);
	});

	describe('what became of one, for the person who pressed', () => {
		const tell = async (answer: () => Promise<MessageOutboxStatus | null>) => {
			await made.service.keep(message('m1'), step);
			const went = await sendAndTell(made.service, message('m1'), answer);
			const left = made.rows.size;
			made.rows.clear();
			return [went, left];
		};

		it('is said as it is, and nothing is left to send', async () => {
			expect(await tell(async () => 'sent')).toEqual(['sent', 0]);
			expect(await tell(async () => 'failed')).toEqual(['failed', 0]);
			expect(await tell(async () => 'suppressed_use_disabled')).toEqual(['not_sent', 0]);
			expect(await tell(async () => null)).toEqual(['not_sent', 0]);
		});

		it('is waiting, never failed, while another copy sends it or the round will', async () => {
			expect(await tell(async () => 'queued')).toEqual(['waiting', 1]);
			expect(await tell(() => Promise.reject(new Error('the database is away')))).toEqual(['waiting', 1]);
		});

		it('has failed when nobody keeps it for the round', async () => {
			expect(await sendAndTell(null, message('m1'), async () => 'sent')).toBe('sent');
			expect(await sendAndTell(null, message('m1'), () => Promise.reject(new Error('away')))).toBe('failed');
		});
	});

	it('sends in its round what a stopped copy left, and says nothing when nothing was left', async () => {
		expect(await round()).toBeUndefined();
		await made.service.keep(message('m1'), step);
		await made.service.keep(message('m2'), step);
		await made.service.keep(message('other', { kind: 'admin_invite' }), step);
		// Held by the copy that made the change.
		expect(await round()).toBeUndefined();
		holdsLapse();
		expect(await round()).toBe('finished 2');
		// A kind nobody in this process sends is left to the copies that do.
		expect([told, [...made.rows.keys()]]).toEqual([['m1', 'm2'], ['other']]);
	});

	it('starts no further message once its copy is stopping', async () => {
		await made.service.keep(message('m1'), step);
		holdsLapse();
		expect(await made.service.round({ signal: AbortSignal.abort() })).toBeUndefined();
		expect(told).toEqual([]);
	});

	it('looks again later at one that has no answer yet, and leaves one another copy is sending', async () => {
		await made.service.keep(message('m1'), step);
		holdsLapse();
		outcome = 'later';
		expect(await round()).toBeUndefined();
		expect((made.rows.get('m1')?.heldUntil ?? 0) - Date.now()).toBeGreaterThan(4 * 60_000);
		holdsLapse();
		outcome = 'held';
		expect(await round()).toBeUndefined();
		expect(told).toEqual(['m1', 'm1']);
		expect(made.rows.get('m1')?.stops).toBe(0);
	});

	it('keeps one that waits for an answer for as long as the answer takes, and sends it then', async () => {
		const DAY = 24 * 60 * 60_000;
		vi.useFakeTimers();
		try {
			await made.service.keep(message('m1'), step);
			outcome = 'later';
			for (let day = 1; day <= 5; day += 1) {
				vi.advanceTimersByTime(DAY);
				await round();
			}
			expect(await made.service.stillWaiting(['m1'])).toEqual(['m1']);
			outcome = 'done';
			vi.advanceTimersByTime(DAY);
			expect([await round(), told.length]).toEqual(['finished 1', 6]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves one that nobody could send in three days', async () => {
		vi.useFakeTimers();
		try {
			await made.service.keep(message('m1'), step);
			vi.advanceTimersByTime(3 * 24 * 60 * 60_000);
			expect([await round(), told, await made.service.stillWaiting(['m1'])]).toEqual([undefined, [], []]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives one up after five faults of our own, and counts none while the database is away', async () => {
		await made.service.keep(message('m1'), step);
		vi.spyOn(made.repository, 'couldNot').mockRejectedValueOnce(new Error('away'));
		for (const fault of [new Error('away'), 'broken', ...Array.from({ length: 3 }, () => new Error('wrong'))]) {
			outcome = fault;
			holdsLapse();
			expect(await round()).toBeUndefined();
		}
		expect(made.rows.get('m1')?.stops).toBe(4);
		holdsLapse();
		expect(await round()).toBe('finished 1');
		expect([told.length, made.rows.size]).toEqual([6, 0]);
	});

	it('never lets the change fail when nobody sends its kind', async () => {
		await expect(made.service.send(message('m1', { kind: 'newsletter_confirm' }))).resolves.toBeUndefined();
	});

	it('runs its round as one timed job of all copies', async () => {
		const jobs: JobDefinition[] = [];
		const service = new WaitingMessages(made.repository, {
			register: (job: JobDefinition) => void jobs.push(job),
		} as unknown as ScheduledJobs);
		service.onModuleInit();
		expect(jobs.map((job) => [job.name, job.every, job.record])).toEqual([
			['waiting-message-round', 20_000, 'work-only'],
		]);
		await expect(jobs[0]?.run(wholeRound as never)).resolves.toBeUndefined();
		// Without the schedule (a script), it registers nothing.
		expect(() => made.service.onModuleInit()).not.toThrow();
	});
});

describe('a service made by hand, with no list', () => {
	it('sends its message at once, and one nobody sends goes nowhere', async () => {
		const list = withoutWaiting();
		const told: string[] = [];
		list.onSend('order', async ({ id }) => {
			told.push(id);
			return 'done';
		});
		await list.keep(message('m1'), step);
		await list.send(message('m1'));
		await list.send(message('m2', { kind: 'gift_card' }));
		await list.done('m1');
		expect(told).toEqual(['m1']);
	});
});
