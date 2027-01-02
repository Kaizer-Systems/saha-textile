import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { type MessageOutboxStatus, type MessageWent, messageWent } from '@saha-textile/contracts';
import type {
	StuckWork,
	TransactionContext,
	WaitingMessage,
	WaitingMessageKind,
	WaitingMessageRepository,
} from '@saha-textile/core-domain';

import { type JobContext, ScheduledJobs, defineJob } from './cluster';
import { maskPersonalData } from './log-masking';
import { WAITING_MESSAGE_REPOSITORY } from './tokens';

const MINUTE = 60_000;

/** A copy that stopped between a change and its message is made good within about a minute and a half. */
export const WAITING_MESSAGE_ROUND_MS = 20_000;

/** How long the copy that made a change, or took its message over, has for sending it. */
const HOLD_MS = MINUTE;

/** A message is looked at again after this long when what it tells has no answer yet (a refund at its gateway). */
const LATER_MS = 5 * MINUTE;

/**
 * Later than three days a message tells nobody anything they don't know: MongoDB takes it off. One that waits for an
 * answer has them from that answer on, and a job has no end.
 */
const SEND_WITHIN_MS = 3 * 24 * 60 * MINUTE;

/** Two weeks after a changed email or phone its owner has noticed it, or asked us: a warning is of no use any more. */
export const WARNED_FOR_DAYS = 14;

/** The messages that have to arrive: none is given up after a few faults, and each is tried for this long. */
const TRIED_FOR_MS: { readonly [kind in WaitingMessageKind]?: number } = {
	contact_change: WARNED_FOR_DAYS * 24 * 60 * MINUTE,
};

/** A message this copy and others could not finish so often is taken off: something about it is wrong. */
const MOST_STOPS = 5;

/**
 * Work for the image worker, and a message that has to arrive (`TRIED_FOR_MS`), stay on the list when they failed as often
 * as they are tried. They are tried again after this long: what was wrong may have been put right by then.
 */
export const STUCK_AGAIN_MS = 24 * 60 * MINUTE;

/** How many rows one round looks at again, of those whose work somebody has: an import leaves thousands of them. */
const LOOKED_AT_A_ROUND = 200;

/**
 * `done`: sent, refused for good or nothing left to say. `later`: what it tells is not known yet. `held`: another copy has
 * it, or what takes it is away for a moment; it is looked at again once its hold is over. `lookAgainMs`: somebody else has
 * the work and takes the row off when it is done; should that never come, the round asks again after that time.
 */
export type WaitingMessageOutcome = 'done' | 'later' | 'held' | { lookAgainMs: number };

type Sender = (message: WaitingMessage) => Promise<WaitingMessageOutcome>;

/** What a service that sends a message after its step uses of the list. */
export type WaitingList = Pick<WaitingMessages, 'onSend' | 'keep' | 'send' | 'done'>;

/**
 * Messages that follow a change: an order placed, somebody invited, a sign-in address changed. Each is written down in
 * the change's own transaction (`keep`), sent right after it by the same copy, and then taken off (`done`). When that
 * copy stops in between, the round sends it from another one.
 *
 * - A row names the record and never what the message says. The service that wrote it reads the address and the facts
 *   when it sends (`onSend`), and sends nothing when they no longer hold: no "Order confirmed" for a cancelled order.
 * - One copy at a time holds a row, on the database's clock. The message's own key in the message outbox is the last
 *   guard, so a slow copy that is overtaken still sends one message.
 * - One try, as before: a message MSG91 refuses, or that is switched off, is recorded in the message outbox and is done.
 *   Only a fault of our own (the database did not answer) is tried again, and not for ever.
 * - Work for the image worker (`media_job`) has no end: its row stays until the worker says that the work is done.
 */
@Injectable()
export class WaitingMessages implements OnModuleInit {
	private readonly logger = new Logger('WaitingMessages');
	private readonly senders = new Map<WaitingMessageKind, Sender>();

	constructor(
		@Inject(WAITING_MESSAGE_REPOSITORY) private readonly messages: WaitingMessageRepository,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'waiting-message-round',
				every: WAITING_MESSAGE_ROUND_MS,
				leaseMs: 2 * MINUTE,
				record: 'work-only',
				run: (context) => this.round(context),
			}),
		);
	}

	/** Called by the service that writes a kind down, when its module starts: how that kind is sent. */
	onSend(kind: WaitingMessageKind, send: Sender): void {
		this.senders.set(kind, send);
	}

	/** Writes a message down in the step of the change it follows. With `sendWithinMs` null it stays until it is done. */
	keep(
		message: WaitingMessage,
		context: TransactionContext,
		sendWithinMs: number | null = TRIED_FOR_MS[message.kind] ?? SEND_WITHIN_MS,
	): Promise<void> {
		return this.messages.add(message, { sendWithinMs, holdMs: HOLD_MS }, context);
	}

	/** Sends a message right after its step. The change stands whatever happens here, so this never throws. */
	async send(message: WaitingMessage): Promise<void> {
		await this.finish(message);
	}

	/** Sent by the caller itself: off the list. Left on it when that fails, the round finds it sent and takes it off. */
	async done(id: string): Promise<void> {
		await this.messages.remove(id).catch((error: unknown) => {
			this.logger.warn(`${id} was sent and is still on the list: ${reasonOf(error)}`);
		});
	}

	/** The messages of a kind that failed as often as they are tried, and since when. */
	stuckMessages(kind: WaitingMessageKind, limit: number): Promise<{ message: WaitingMessage; since: string }[]> {
		return this.messages.stuckMessages(kind, limit);
	}

	/** Which of these still wait to be sent: what the order page says of a message that has not gone. */
	stillWaiting(ids: readonly string[]): Promise<string[]> {
		return this.messages.stillWaiting(ids);
	}

	/** Work of this kind that failed as often as it is tried, by what it is; `named`: how many records of each it names. */
	stuckWork(kind: WaitingMessageKind, named: number): Promise<StuckWork[]> {
		return this.messages.stuckWork(kind, named);
	}

	/**
	 * One round; what it did, for the run record, or nothing when no message was waiting. Each time it takes, of what no
	 * copy holds, what waited longest: a message first, then work nobody has handed over, and only then, so many a round,
	 * work that somebody has and what is stuck. So an import with thousands of photos keeps no message and no other save waiting.
	 */
	async round(context: Pick<JobContext, 'signal'>): Promise<string | void> {
		const kinds = [...this.senders.keys()];
		const messages = kinds.filter((kind) => kind !== 'media_job');
		const lasting = kinds.filter((kind) => TRIED_FOR_MS[kind]);
		let work = kinds.filter((kind) => kind === 'media_job');
		let [finished, looked] = [0, 0];
		while (!context.signal.aborted) {
			let next = messages.length ? await this.messages.claimNext(messages, HOLD_MS) : null;
			if (!next && work.length) next = await this.messages.claimNext(work, HOLD_MS);
			const again = [...lasting, ...work];
			if (!next && again.length && looked < LOOKED_AT_A_ROUND) {
				next = await this.messages.claimNext(again, HOLD_MS, { seen: true });
				looked += 1;
			}
			if (!next) break;
			const outcome = await this.finish(next);
			if (outcome === 'done' || typeof outcome === 'object') finished += 1;
			// The queue is away: it would refuse the others as well, so they wait for a later round.
			else if (next.kind === 'media_job') work = [];
		}
		if (finished) return `finished ${finished}`;
	}

	/** What became of the message; a fault of our own leaves it `held`, until it is given up. */
	private async finish(message: WaitingMessage): Promise<WaitingMessageOutcome> {
		const { id, request } = message;
		try {
			const outcome = await this.senderOf(message.kind)(message);
			// Its time to be sent starts once there is something to tell: a gateway may take a week over a refund.
			if (outcome === 'later') await this.messages.putOff(id, LATER_MS, SEND_WITHIN_MS);
			else if (outcome === 'done') await this.messages.remove(id, request);
			else if (outcome !== 'held' && request) await this.messages.lookAgain({ id, request }, outcome.lookAgainMs);
			return outcome;
		} catch (error) {
			this.logger.error(
				`${id} could not be finished; it is tried again`,
				error instanceof Error ? error.stack : String(error),
			);
			return (await this.givenUp(message, reasonOf(error))) ? 'done' : 'held';
		}
	}

	private senderOf(kind: WaitingMessageKind): Sender {
		const sender = this.senders.get(kind);
		if (!sender) throw new Error(`Nobody sends messages of the kind ${kind}`);
		return sender;
	}

	/**
	 * Counts the stop. Too many of them and the message is taken off, while work for the worker and a message that has to
	 * arrive stay and say why; the database not answering counts none.
	 */
	private async givenUp({ id, kind, request }: WaitingMessage, reason: string): Promise<boolean> {
		try {
			if ((await this.messages.couldNot(id, request)) < MOST_STOPS) return false;
			if (request || TRIED_FOR_MS[kind]) {
				const row = { id, ...(request ? { request } : {}) };
				await this.messages.stuck(row, maskPersonalData(reason).slice(0, 300), STUCK_AGAIN_MS);
			} else await this.messages.remove(id);
			this.logger.error(`${id} is given up after ${MOST_STOPS} tries`);
			return true;
		} catch {
			return false;
		}
	}
}

/**
 * Sends a message right after its step, as `WaitingMessages.send` does, and answers what became of it, for the person
 * who pressed. `deliver` sends it and answers the sender's status, or null when there was nothing to send. What the
 * message follows stands whatever happens here: a fault of our own leaves it on the list for the round, so it is
 * `waiting` and not failed.
 */
export async function sendAndTell(
	waiting: Pick<WaitingMessages, 'done'> | null,
	{ id }: Pick<WaitingMessage, 'id'>,
	deliver: () => Promise<MessageOutboxStatus | null>,
): Promise<MessageWent> {
	try {
		const status = await deliver();
		const went = status ? messageWent(status) : 'not_sent';
		if (went !== 'waiting') await waiting?.done(id);
		return went;
	} catch (error) {
		new Logger('WaitingMessages').warn(`${id} could not be sent right after its step: ${reasonOf(error)}`);
		return waiting ? 'waiting' : 'failed';
	}
}

/** For a service made by hand (a unit test, a script): nothing waits, a message goes at once. The app always wires the list. */
export function withoutWaiting(): WaitingList {
	const senders = new Map<WaitingMessageKind, Sender>();
	return {
		onSend: (kind, send) => void senders.set(kind, send),
		keep: async () => {},
		send: async (message) => void (await senders.get(message.kind)?.(message)),
		done: async () => {},
	};
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
