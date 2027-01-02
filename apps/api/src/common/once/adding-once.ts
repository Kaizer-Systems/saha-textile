import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

import {
	type OnceAdded,
	OnceKeyBusyError,
	type OnceKeyOf,
	type OnceKeyRepository,
	type OnceKeyRow,
	OnceKeyTakenError,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import type { FastifyRequest } from 'fastify';

import { currentRequest } from '../request-context';
import { hashOf, savedAlready } from './once-contents';
import type { OnceKind } from './once-kinds';

/** How long a save waits for the same save at work in another request, before the person is told it is still being saved. */
const STILL_SAVING_MS = 10_000;
/** How often it looks again meanwhile. */
const LOOK_AGAIN_MS = 100;

/** The once-only save a request asks for, laid ready by `OnceInterceptor` for the step that adds the record. */
export interface PendingSave {
	readonly kind: OnceKind;
	readonly of: OnceKeyOf;
	/** SHA-256 (hex) of the address and the contents. */
	readonly contents: string;
	readonly keys: OnceKeyRepository;
	/** Its step is running, so a step inside it is part of it. */
	open: boolean;
	/** This request has saved it. */
	done: boolean;
}

export type RequestWithSave = FastifyRequest & { pendingSave?: PendingSave };

/** What a step added: the record itself will do, for the key keeps its id and its number and nothing else. */
export interface Added {
	readonly id: string;
	readonly number?: string | null;
}

/** A service made by hand (a unit test, a script) has no database steps; the app always wires them. */
const WITHOUT_STEPS: Pick<TransactionManagerPort, 'withTransaction'> = { withTransaction: (work) => work({}) };

type Steps = Pick<TransactionManagerPort, 'withTransaction'> | null;

const pendingSave = (kind: OnceKind): PendingSave | undefined => {
	const save = (currentRequest() as RequestWithSave | undefined)?.pendingSave;
	return save?.kind === kind ? save : undefined;
};

const listOf = (added: Added | readonly Added[]): OnceAdded[] =>
	('id' in added ? [added] : added).map(({ id, number }) => ({ id, number: number ?? null }));

/**
 * One database step that adds a record, once for one opening of a form. The request's once-only key is written first, then
 * `work` runs, then what it added is noted on the key: all of it is saved, or none. Everything the record needs is written
 * in this step (its number, its log line), and nothing outside the database is called in it.
 *
 * A step of the same kind inside this one is part of it. Outside a request that carries a key (a timed job, an import, a
 * step of another kind) it is a plain step. `added` names what `work` added: one record or several, or a part of one, whose
 * number is then left out (the number is what the person is told to look for).
 *
 * The same save at work in another request is waited for: when that one is done this one adds nothing, and when it fails
 * this one goes on.
 */
export async function addingOnce<T>(
	transactions: Steps,
	kind: OnceKind,
	work: (context: TransactionContext) => Promise<T>,
	added: (record: T) => Added | readonly Added[],
): Promise<T> {
	const save = pendingSave(kind);
	const steps = transactions ?? WITHOUT_STEPS;
	return !save || save.open ? steps.withTransaction(work) : keptOnce(steps, save, work, added);
}

/**
 * For what has to be taken back in the request that saved it (the mailbox refused the mail an order says was sent): its
 * key goes in the same step, so the same form can be sent again. Anywhere else there is no key to take off.
 */
export async function forgetOnce(kind: OnceKind, context: TransactionContext): Promise<void> {
	const save = pendingSave(kind);
	if (save?.done) await save.keys.forget(save.of, context);
}

/**
 * The last part of a new record's id, for a record whose file is kept outside the database before its step and is named
 * after it. The same save gets the same one each time it is tried, so a form sent twice at the same moment, or again
 * after the server stopped halfway, writes the same file again instead of leaving one that no record knows. It can't be
 * guessed: the form's key is in it. Outside a request that carries a key each is new.
 */
export function onceId(kind: OnceKind): string {
	const save = pendingSave(kind);
	return save
		? hashOf(JSON.stringify([save.of.person, save.of.route, save.of.key, save.contents])).slice(0, 32)
		: randomUUID();
}

/** One of the several records of a route marked `@AddsEachOnce`, by its own name in what the page sent. */
export interface OneOfSeveral {
	/** What stays the same however often the form is sent: the product it is a copy of, the person whose pay it changes. */
	readonly name: string;
	/** What the page can change about it between two tries. One that was added with something else in it is refused. */
	readonly contents?: unknown;
}

/**
 * One of several records that a route marked `@AddsEachOnce` adds, each in a step of its own, so that one that fails never
 * stops the others. It is kept under the form's key and its own name (`item`). One that was added already is not added
 * again: `again` reads it as it is now.
 *
 * `prepare` is what the save works out first and may be refused by. It is asked only while the record isn't there yet: a
 * change of pay, looked at after it was saved, is refused as "not after the last one".
 */
export async function addingEachOnce<T, Ready = undefined>(
	transactions: Steps,
	kind: OnceKind,
	item: OneOfSeveral,
	work: (context: TransactionContext, ready: Ready) => Promise<T>,
	added: (record: T) => Added,
	again: (id: string) => Promise<T>,
	prepare?: () => Promise<Ready>,
): Promise<T> {
	const save = pendingSave(kind);
	const steps = transactions ?? WITHOUT_STEPS;
	const prepared = async () => (await prepare?.()) as Ready;
	if (!save) {
		const ready = await prepared();
		return steps.withTransaction((context) => work(context, ready));
	}
	const contents = item.contents === undefined ? save.contents : hashOf(JSON.stringify(item.contents));
	const one: PendingSave = { ...save, contents, of: { ...save.of, key: `${save.of.key}/${item.name}` } };
	const found = (row: OnceKeyRow): Promise<T> => {
		if (item.contents !== undefined && row.contents !== contents) throw savedAlready(row);
		return again(String(row.added[0]?.id));
	};
	const first = await save.keys.find(one.of);
	if (first) return found(first);
	try {
		const ready = await prepared();
		return await keptOnce(steps, one, (context) => work(context, ready), added);
	} catch (error) {
		// Whatever stopped it, another request may have added the same one meanwhile.
		const other = await save.keys.find(one.of);
		if (other) return found(other);
		throw error;
	}
}

/** The step, with the save's key in it; the same save at work in another request is waited for. */
async function keptOnce<T>(
	transactions: Pick<TransactionManagerPort, 'withTransaction'>,
	save: PendingSave,
	work: (context: TransactionContext) => Promise<T>,
	added: (record: T) => Added | readonly Added[],
): Promise<T> {
	const { kind } = save;
	const until = Date.now() + STILL_SAVING_MS;
	for (;;) {
		try {
			const record = await transactions.withTransaction((context) => keptWith(save, work, added, context));
			save.done = true;
			return record;
		} catch (error) {
			if (error instanceof OnceKeyTakenError && save.done)
				throw new Error(
					`Two separate steps add a ${kind} in one request: the second would be lost. Put both in one.`,
					{ cause: error },
				);
			if (!(error instanceof OnceKeyBusyError) || Date.now() >= until) throw error;
			await pause(LOOK_AGAIN_MS);
		}
	}
}

/** The step itself; the database may run it more than once, each time from the start. */
async function keptWith<T>(
	save: PendingSave,
	work: (context: TransactionContext) => Promise<T>,
	added: (record: T) => Added | readonly Added[],
	context: TransactionContext,
): Promise<T> {
	await save.keys.keep({ ...save.of, contents: save.contents, savedAt: new Date().toISOString() }, context);
	save.open = true;
	try {
		const record = await work(context);
		await save.keys.made(save.of, listOf(added(record)), context);
		return record;
	} finally {
		save.open = false;
	}
}
