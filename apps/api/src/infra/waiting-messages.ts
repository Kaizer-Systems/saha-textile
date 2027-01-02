import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { type MessageOutboxStatus, type MessageWent, messageWent } from '@saha-textile/contracts';
import type {
	TransactionContext,
	WaitingMessage,
	WaitingMessageKind,
	WaitingMessageRepository,
} from '@saha-textile/core-domain';

import { type JobContext, ScheduledJobs, defineJob } from './cluster';
import { WAITING_MESSAGE_REPOSITORY } from './tokens';

const MINUTE = 60_000;

/** A copy that stopped between a change and its message is made good within about a minute and a half. */
export const WAITING_MESSAGE_ROUND_MS = 20_000;

/** How long the copy that made a change, or took its message over, has for sending it. */
const HOLD_MS = MINUTE;

/** A message is looked at again after this long when what it tells has no answer yet (a refund at its gateway). */
const LATER_MS = 5 * MINUTE;

/** Later than three days a message tells nobody anything they don't know: MongoDB takes it off. A job is of use longer. */
const SEND_WITHIN_MS = 3 * 24 * 60 * MINUTE;

/** A message this copy and others could not finish so often is taken off: something about it is wrong. */
const MOST_STOPS = 5;

/**
 * `done`: sent, refused for good or nothing left to say. `later`: what it tells is not known yet. `held`: another copy has
 * it, or what takes it is away for a moment; it is looked at again once its hold is over.
 */
export type WaitingMessageOutcome = 'done' | 'later' | 'held';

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

	/** Writes a message down in the step of the change it follows. */
	keep(message: WaitingMessage, context: TransactionContext, sendWithinMs = SEND_WITHIN_MS): Promise<void> {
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

	/** Which of these still wait to be sent: what the order page says of a message that has not gone. */
	stillWaiting(ids: readonly string[]): Promise<string[]> {
		return this.messages.stillWaiting(ids);
	}

	/** One round; what it did, for the run record, or nothing when no message was waiting. */
	async round(context: Pick<JobContext, 'signal'>): Promise<string | void> {
		const kinds = [...this.senders.keys()];
		let finished = 0;
		while (!context.signal.aborted) {
			const message = await this.messages.claimNext(kinds, HOLD_MS);
			if (!message) break;
			if (await this.finish(message)) finished += 1;
		}
		if (finished) return `finished ${finished}`;
	}

	/** True once there is nothing left to do for the message. */
	private async finish(message: WaitingMessage): Promise<boolean> {
		try {
			const outcome = await this.senderOf(message.kind)(message);
			if (outcome === 'later') await this.messages.putOff(message.id, LATER_MS);
			if (outcome === 'done') await this.messages.remove(message.id);
			return outcome === 'done';
		} catch (error) {
			this.logger.error(
				`${message.id} could not be finished; it is tried again`,
				error instanceof Error ? error.stack : String(error),
			);
			return this.givenUp(message);
		}
	}

	private senderOf(kind: WaitingMessageKind): Sender {
		const sender = this.senders.get(kind);
		if (!sender) throw new Error(`Nobody sends messages of the kind ${kind}`);
		return sender;
	}

	/** Counts the stop. Too many of them and the message is taken off; the database not answering counts none. */
	private async givenUp({ id }: WaitingMessage): Promise<boolean> {
		try {
			if ((await this.messages.couldNot(id)) < MOST_STOPS) return false;
			await this.messages.remove(id);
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
