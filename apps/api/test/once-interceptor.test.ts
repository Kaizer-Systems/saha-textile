import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { EVERY_PLACE, type PlaceReach } from '@saha-textile/core-domain';
import { defer, firstValueFrom, from, lastValueFrom, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { addingOnce, forgetOnce, type RequestWithSave } from '../src/common/once/adding-once';
import {
	ADDS_ONCE_KEY,
	AddsEachOnce,
	AddsOnce,
	type OnceMark,
	type OnceSaysMore,
} from '../src/common/once/adds-once.decorator';
import type { OnceKind } from '../src/common/once/once-kinds';
import { OnceInterceptor } from '../src/common/once/once.interceptor';
import { runWithRequest } from '../src/common/request-context';
import { OnceKeysInMemory } from './once-keys-in-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('refused_');

/** Every save that adds something happens once: what a second try of the same form is answered with. */

const KEY = '0b0f7a52-9d5c-4d2b-8f0e-6f0f3a1c2d4e';
const adm = (over: Record<string, unknown> = {}) => ({
	userId: 'adm_1',
	audience: 'admin',
	reach: { see: EVERY_PLACE, act: EVERY_PLACE },
	...over,
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

interface Sent {
	key?: unknown;
	/** Null for a visitor who is not signed in. */
	person?: Record<string, unknown> | null;
	body?: unknown;
	url?: string;
	params?: Record<string, string>;
}

/**
 * One API copy with one route that adds a record; two of them made with one `database` are two copies. `work` is what the
 * service does to add it, inside its step; `before` is what it checks ahead of the step.
 */
function copy(database: OnceKeysInMemory, kind: OnceKind = 'supplier', more: OnceSaysMore = {}) {
	const controller = { get: vi.fn(async (id: string): Promise<unknown> => ({ id, read: 'as it is now' })) };
	class Suppliers {
		create() {}
		list() {}
	}
	AddsOnce<typeof controller>(kind, (own, { id }) => own.get(id), more)(
		Suppliers.prototype,
		'create',
		Object.getOwnPropertyDescriptor(Suppliers.prototype, 'create') as PropertyDescriptor,
	);
	const placed: Record<string, (string | null)[]> = {};
	const resolver = {
		locate: vi.fn(async (id: string) => placed[id]),
		missing: () => ({ message: 'purchase_order_missing', issues: [{ code: 'purchase_order_missing' }] }),
	};
	const modules = { get: vi.fn(() => controller) };
	const reflector = { get: (name: string, handler: object) => Reflect.getMetadata(name, handler) as OnceMark };
	const interceptor = new OnceInterceptor(reflector as never, modules as never, database, {
		of: () => resolver,
	} as never);
	const work = vi.fn(async (): Promise<{ id: string; number?: string }> => ({ id: 'sup_1', number: 'SUP-1' }));
	const before = vi.fn(async () => undefined as unknown);

	/** A request as Fastify hands it on, through the interceptor and the handler behind it. */
	const send = ({ key = `"${KEY}"`, person = adm(), body, url = '/suppliers', params = {} }: Sent = {}) => {
		const request = {
			id: 'req_1',
			method: 'POST',
			url,
			params,
			body: body ?? { name: 'Shantipur Weavers' },
			headers: { 'idempotency-key': key },
			principal: person ?? undefined,
			routeOptions: { url: '/suppliers' },
		} as unknown as RequestWithSave;
		const context = {
			getHandler: () => Suppliers.prototype.create,
			getClass: () => Suppliers,
			switchToHttp: () => ({ getRequest: () => request }),
		};
		const handler = () =>
			defer(() =>
				from(
					(async () => {
						await before();
						return addingOnce(database, kind, work, (made) => made);
					})(),
				),
			);
		return runWithRequest(request, async () => {
			const answer = (await interceptor.intercept(context as never, { handle: handler })) as Observable<unknown>;
			return lastValueFrom(answer);
		});
	};
	return { send, work, before, controller, modules, resolver, placed, interceptor, Suppliers };
}

/** The refusal as the page gets it: its status, code and values. */
async function refused(answer: Promise<unknown>) {
	const error = (await answer.then(
		() => Promise.reject(new Error('expected a refusal')),
		(reason: unknown) => reason,
	)) as { getStatus(): number; getResponse(): { issues: { code: string; params?: unknown }[] } };
	const [issue] = error.getResponse().issues;
	return { status: error.getStatus(), code: issue?.code, ...(issue?.params ? { params: issue.params } : {}) };
}

describe('a route that adds something, and the form behind it', () => {
	it('leaves a route without the mark alone, whatever it is sent', async () => {
		const { interceptor, Suppliers } = copy(new OnceKeysInMemory());
		const context = { getHandler: () => Suppliers.prototype.list };
		const answer = interceptor.intercept(context as never, { handle: () => from(['the list']) });
		expect(await firstValueFrom(answer as Observable<unknown>)).toBe('the list');
	});

	it.each([
		['no key', undefined],
		['a key without its quotes', KEY],
		['two keys', [`"${KEY}"`, `"${KEY}"`]],
	])('refuses a save with %s, and adds nothing', async (_name, key) => {
		const { send, work } = copy(new OnceKeysInMemory());
		const sent = send({ key: key ?? null });
		expect(await refused(sent)).toEqual({ status: 400, code: 'once_key_missing' });
		expect(work).not.toHaveBeenCalled();
	});

	it('answers the second try with the record as it is now, and adds nothing', async () => {
		const { send, work, controller, modules, Suppliers } = copy(new OnceKeysInMemory());
		expect(await send()).toEqual({ id: 'sup_1', number: 'SUP-1' });
		expect(await send()).toEqual({ id: 'sup_1', read: 'as it is now' });
		expect(work).toHaveBeenCalledOnce();
		expect(controller.get).toHaveBeenCalledExactlyOnceWith('sup_1');
		expect(modules.get).toHaveBeenCalledWith(Suppliers, { strict: false });
	});

	it('hands the second answer the person, the path and the contents', async () => {
		const database = new OnceKeysInMemory();
		const { send, Suppliers } = copy(database);
		const again = vi.fn((_controller: never, _save: unknown) => 'again');
		Reflect.defineMetadata(ADDS_ONCE_KEY, { kind: 'supplier', again }, Suppliers.prototype.create);
		const sent = { params: { id: 'ent_1' }, body: { amountINR: 50 } };
		await send(sent);
		expect(await send(sent)).toBe('again');
		expect(again.mock.calls[0]?.[1]).toEqual({
			id: 'sup_1',
			added: [{ id: 'sup_1', number: 'SUP-1' }],
			principal: adm(),
			...sent,
		});
	});

	it('is another save for another key, another person and another form', async () => {
		const { send, work } = copy(new OnceKeysInMemory());
		await send();
		await send({ key: `"${KEY.replace('0b', '1c')}"` });
		await send({ person: adm({ userId: 'adm_2' }) });
		expect(work).toHaveBeenCalledTimes(3);
	});

	it('says what was saved when the contents or the address changed in between', async () => {
		const { send, work } = copy(new OnceKeysInMemory());
		await send();
		const already = { status: 422, code: 'once_saved_already', params: { number: 'SUP-1' } };
		expect(await refused(send({ body: { name: 'Shantipur Weaver' } }))).toEqual(already);
		expect(await refused(send({ url: '/suppliers?copy=1' }))).toEqual(already);
		expect(work).toHaveBeenCalledOnce();
	});

	it('names no number where there is none, and none to a visitor', async () => {
		const unnumbered = { status: 422, code: 'once_saved_already_unnumbered' };
		const plain = copy(new OnceKeysInMemory());
		plain.work.mockResolvedValue({ id: 'sup_1' });
		await plain.send();
		expect(await refused(plain.send({ body: { name: 'Other' } }))).toEqual(unnumbered);

		const visited = copy(new OnceKeysInMemory());
		await visited.send({ person: null });
		expect(await refused(visited.send({ person: null, body: { name: 'Other' } }))).toEqual(unnumbered);
	});

	it('reads a save without contents as one too', async () => {
		const { send, work } = copy(new OnceKeysInMemory());
		await send({ body: null });
		await send({ body: null });
		expect(work).toHaveBeenCalledOnce();
	});

	it('takes what a page makes anew at every press for no change', async () => {
		const { send, work } = copy(new OnceKeysInMemory(), 'mediaZip', { apart: ['reservationId'] });
		const zip = { fileIds: ['a'], reservationId: 'hold_1' };
		await send({ body: zip });
		expect(await send({ body: { ...zip, reservationId: 'hold_2' } })).toMatchObject({ read: 'as it is now' });
		expect(await refused(send({ body: { ...zip, fileIds: ['b'] } }))).toMatchObject({ status: 422 });
		expect(work).toHaveBeenCalledOnce();
	});

	it('keeps no key for a save of the route that writes over what is there', async () => {
		const database = new OnceKeysInMemory();
		const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const { send, work } = copy(database, 'productDraft', {
			when: (body) => (body as { kind?: string }).kind !== 'edit',
		});
		await send({ body: { kind: 'edit', title: 'Silk' } });
		await send({ body: { kind: 'edit', title: 'Silk sari' } });
		expect([work.mock.calls.length, database.rows.size]).toEqual([2, 0]);
		await send({ body: { kind: 'new' } });
		await send({ body: { kind: 'new' } });
		expect([work.mock.calls.length, database.rows.size]).toEqual([3, 1]);
		expect(logged).not.toHaveBeenCalled();
		// The page's key is asked for all the same: whether it sends one must not depend on what was typed.
		expect(await refused(send({ key: null, body: { kind: 'edit' } }))).toMatchObject({ status: 400 });
	});

	it('leaves the finding of several records, each added for itself, to the service', async () => {
		const database = new OnceKeysInMemory();
		const { send, work, Suppliers } = copy(database, 'product');
		AddsEachOnce('product')(
			Suppliers.prototype,
			'create',
			Object.getOwnPropertyDescriptor(Suppliers.prototype, 'create') as PropertyDescriptor,
		);
		const find = vi.spyOn(database, 'find');
		expect(await send()).toEqual({ id: 'sup_1', number: 'SUP-1' });
		expect(find).not.toHaveBeenCalled();
		expect(work).toHaveBeenCalledOnce();
		expect(await refused(send({ key: null }))).toMatchObject({ status: 400 });
	});

	it('says that a record was saved and removed since', async () => {
		const { send, controller } = copy(new OnceKeysInMemory());
		await send();
		controller.get.mockRejectedValueOnce(new NotFoundException());
		expect(await refused(send())).toEqual({ status: 409, code: 'once_saved_removed' });
		controller.get.mockRejectedValueOnce(new Error('the database is gone'));
		await expect(send()).rejects.toThrow('the database is gone');
	});
});

describe('two tries at the same moment, on two copies', () => {
	it('saves one, and answers both with it', async () => {
		vi.useFakeTimers();
		const database = new OnceKeysInMemory();
		const [here, there] = [copy(database), copy(database)];
		let saved = (_made: { id: string }) => {};
		here.work.mockImplementation(() => new Promise((done) => (saved = done)));
		const first = here.send();
		await vi.advanceTimersByTimeAsync(0);
		const second = there.send();
		await vi.advanceTimersByTimeAsync(1_000);
		saved({ id: 'sup_1' });
		expect(await first).toEqual({ id: 'sup_1' });
		await vi.advanceTimersByTimeAsync(100);
		expect(await second).toEqual({ id: 'sup_1', read: 'as it is now' });
		expect(there.work).not.toHaveBeenCalled();
	});

	it('answers with the record when the first one’s own record is what stops the second', async () => {
		const database = new OnceKeysInMemory();
		const [here, there] = [copy(database), copy(database)];
		// The second try looked for the key before the first was saved; its check of the GSTIN came after.
		there.before.mockImplementationOnce(async () => {
			await here.send();
			throw new Error('gstin_taken');
		});
		expect(await there.send()).toEqual({ id: 'sup_1', read: 'as it is now' });
	});

	it('says it is still being saved after ten seconds, and saves nothing', async () => {
		vi.useFakeTimers();
		const database = new OnceKeysInMemory();
		const [here, there] = [copy(database), copy(database)];
		here.work.mockImplementation(() => new Promise(() => undefined));
		void here.send();
		await vi.advanceTimersByTimeAsync(0);
		const second = refused(there.send());
		await vi.advanceTimersByTimeAsync(10_200);
		expect(await second).toEqual({ status: 409, code: 'once_still_saving' });
		expect(there.work).not.toHaveBeenCalled();
	});
});

describe('a save that is refused or fails', () => {
	it('is told as it is, keeps no key, and the corrected form is saved with the same one', async () => {
		const { send, work } = copy(new OnceKeysInMemory());
		work.mockRejectedValueOnce(new ForbiddenException('gstin_taken'));
		await expect(send()).rejects.toThrow('gstin_taken');
		expect(await send({ body: { name: 'Shantipur Weavers', gstin: 'right now' } })).toMatchObject({ id: 'sup_1' });
		expect(work).toHaveBeenCalledTimes(2);
	});

	it('is told as it is too when it fails after it had saved; the next try finds the record', async () => {
		const { interceptor, Suppliers, work, send } = copy(new OnceKeysInMemory());
		const database = Reflect.get(interceptor, 'keys') as OnceKeysInMemory;
		const request = {
			id: 'req_1',
			method: 'POST',
			url: '/suppliers',
			params: {},
			body: { name: 'Shantipur Weavers' },
			headers: { 'idempotency-key': `"${KEY}"` },
			principal: adm(),
			routeOptions: { url: '/suppliers' },
		};
		const context = {
			getHandler: () => Suppliers.prototype.create,
			getClass: () => Suppliers,
			switchToHttp: () => ({ getRequest: () => request }),
		};
		const failsAfterwards = async () => {
			await addingOnce(database, 'supplier', work, (made) => made);
			throw new Error('the message was not sent');
		};
		const sent = runWithRequest(request as never, async () =>
			lastValueFrom(
				(await interceptor.intercept(context as never, {
					handle: () => defer(() => from(failsAfterwards())),
				})) as Observable<unknown>,
			),
		);
		await expect(sent).rejects.toThrow('the message was not sent');
		expect(await send()).toEqual({ id: 'sup_1', read: 'as it is now' });
	});

	it('is saved anew with the same key once what it added was taken back', async () => {
		const database = new OnceKeysInMemory();
		const { send, work, before } = copy(database);
		// The save, and what undoes it in the same request: the mailbox refused the mail it speaks of.
		before.mockImplementationOnce(async () => {
			await addingOnce(database, 'supplier', work, (made) => made);
			await forgetOnce('supplier', {});
			throw new ForbiddenException('mail_refused');
		});
		await expect(send()).rejects.toThrow('mail_refused');
		expect(await send()).toEqual({ id: 'sup_1', number: 'SUP-1' });
		expect(work).toHaveBeenCalledTimes(2);
	});

	it('keeps its key when something else is taken back, or nothing was saved', async () => {
		const database = new OnceKeysInMemory();
		const { send, work, before } = copy(database);
		before.mockImplementationOnce(async () => {
			await forgetOnce('supplier', {});
			await addingOnce(database, 'supplier', work, (made) => made);
			await forgetOnce('purchaseOrderMail', {});
			throw new Error('something else');
		});
		await expect(send()).rejects.toThrow('something else');
		expect(await send()).toEqual({ id: 'sup_1', read: 'as it is now' });
		// Outside a request there is no key at all.
		await expect(forgetOnce('supplier', {})).resolves.toBeUndefined();
	});

	it('writes no line in the log for an answer that says nothing was added', async () => {
		const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const { interceptor, Suppliers } = copy(new OnceKeysInMemory(), 'shopEvent', {
			nothing: (answer) => (answer as { eventId: string | null }).eventId === null,
		});
		const request = {
			method: 'POST',
			url: '/sales',
			headers: { 'idempotency-key': `"${KEY}"` },
			routeOptions: { url: '/sales' },
		};
		const context = {
			getHandler: () => Suppliers.prototype.create,
			switchToHttp: () => ({ getRequest: () => request }),
		};
		const answered = async (answer: unknown) =>
			lastValueFrom(
				(await interceptor.intercept(context as never, {
					handle: () => from([answer]),
				})) as Observable<unknown>,
			);
		await answered({ eventId: null });
		expect(logged).not.toHaveBeenCalled();
		await answered({ eventId: 'evt_1' });
		expect(logged).toHaveBeenCalledExactlyOnceWith('POST /sales answered without keeping its once-only key');
	});

	it('writes a line in the log when a route answered without keeping its key, naming the route alone', async () => {
		const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const { interceptor, Suppliers } = copy(new OnceKeysInMemory());
		const request = {
			method: 'POST',
			url: '/suppliers?phone=9800000000',
			headers: { 'idempotency-key': `"${KEY}"` },
			routeOptions: { url: '/suppliers' },
		};
		const context = {
			getHandler: () => Suppliers.prototype.create,
			switchToHttp: () => ({ getRequest: () => request }),
		};
		const answer = await interceptor.intercept(context as never, { handle: () => from(['saved in no step']) });
		expect(await lastValueFrom(answer as Observable<unknown>)).toBe('saved in no step');
		expect(logged).toHaveBeenCalledExactlyOnceWith('POST /suppliers answered without keeping its once-only key');
	});
});

describe('the second answer and the rights the person has now', () => {
	const at = (...ids: string[]): PlaceReach => ({ see: { every: false, ids }, act: { every: false, ids } });

	it('shows a record of a location only to someone who still sees that location', async () => {
		const database = new OnceKeysInMemory();
		const { send, placed, controller } = copy(database, 'purchaseOrder');
		placed['sup_1'] = ['loc_bar'];
		await send({ person: adm({ reach: at('loc_bar') }) });
		expect(await send({ person: adm({ reach: at('loc_bar') }) })).toMatchObject({ read: 'as it is now' });
		await expect(send({ person: adm({ reach: at('loc_mad') }) })).rejects.toBeInstanceOf(NotFoundException);
		await expect(send({ person: adm({ reach: undefined }) })).rejects.toBeInstanceOf(NotFoundException);
		expect(controller.get).toHaveBeenCalledOnce();
	});

	it('answers a record that is at no location any more as one that is not there', async () => {
		const { send } = copy(new OnceKeysInMemory(), 'purchaseOrder');
		const person = adm({ reach: at('loc_bar') });
		await send({ person });
		await expect(send({ person })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('asks no location of a shopper, whose own account is judged by the handler', async () => {
		const { send, resolver } = copy(new OnceKeysInMemory(), 'order');
		const person = { userId: 'cus_1', audience: 'storefront' };
		await send({ person });
		expect(await send({ person })).toMatchObject({ read: 'as it is now' });
		expect(resolver.locate).not.toHaveBeenCalled();
	});
});
