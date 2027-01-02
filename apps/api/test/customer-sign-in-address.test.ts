import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import type { AuditLog, Customer } from '@saha-textile/contracts';
import { DuplicateIdentifierError, type SignInAddressChange } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { contactNoticesInMemory, wholeRound } from './waiting-messages-copy';

/**
 * Staff change a customer's sign-in email or mobile: the write and its record together, every way in ended before and
 * after it, and the old details warned. Two saves at once are in `sign-in-address-change-replica-set.test.ts`.
 */

const ACTOR = { actorUserId: 'adm_1', requestId: 'req-1' };
const held = (over: Partial<Customer> = {}): Customer => ({
	id: 'cus_1',
	email: 'old@example.test',
	emailVerified: true,
	phone: '+91 98300 12345',
	phoneVerified: true,
	displayName: 'Asha',
	status: 'active',
	identities: [],
	addresses: [],
	contacts: [],
	savedSizes: [],
	measurementProfiles: [],
	guestCartId: null,
	...over,
});

describe('a customer’s sign-in address changed by staff', () => {
	const steps: string[] = [];
	const transactions = {
		withTransaction: vi.fn(async (work: (context: object) => Promise<unknown>) => {
			steps.push('step begun');
			const done = await work({ session: 'tx' });
			steps.push('step saved');
			return done;
		}),
	};
	/** The customer as they are stored. */
	let stored = held();
	const customers = {
		findById: vi.fn(async (): Promise<Customer | null> => stored),
		findByEmail: vi.fn(async (): Promise<{ id: string } | null> => null),
		changeSignInAddress: vi.fn(async (_id: string, change: SignInAddressChange): Promise<Customer | null> => {
			steps.push('written');
			stored = held({
				...(change.email ? { email: change.email.to } : {}),
				...(change.phone ? { phone: change.phone.to } : {}),
			});
			return stored;
		}),
	};
	const sessions = { revokeAllForUser: vi.fn(async () => (steps.push('sessions ended'), 1)) };
	const linksEnded = { revokeAllForUser: vi.fn(async () => 0) };
	const otps = { revokeOpenFor: vi.fn(async () => 0) };
	const pending = { findByCustomerId: vi.fn(async () => null), deleteByCustomerId: vi.fn(async () => true) };
	const audit = {
		append: vi.fn(async (_entry: AuditLog, _context: unknown) => undefined),
		findById: vi.fn(async (id: string) =>
			audit.append.mock.calls.map(([line]) => line).find((line) => line.id === id),
		),
	};
	const consents = { contactChanged: vi.fn(async () => undefined) };
	const notifications = { send: vi.fn(async (_message: Record<string, unknown>) => ({ status: 'sent' }) as unknown) };
	const countries = { refuseMobile: vi.fn(async () => undefined) };

	let { waiting, notices } = contactNoticesInMemory({ notifications, customers, audit });

	const service = (wired: { notices?: unknown; consents?: unknown; countries?: unknown } = {}) =>
		new CustomerLifecycleService(
			transactions as never,
			customers as never,
			{} as never,
			sessions as never,
			linksEnded as never,
			linksEnded as never,
			otps as never,
			pending as never,
			audit as never,
			new LibphonenumberPhoneCodes(),
			(wired.consents === undefined ? consents : wired.consents) as never,
			(wired.notices === undefined ? notices : wired.notices) as never,
			(wired.countries === undefined ? countries : wired.countries) as never,
		);
	const codeOf = (work: Promise<unknown>) =>
		work.then(
			() => 'saved',
			(error: { response?: { issues?: { code: string }[] }; message: string }) =>
				error.response?.issues?.[0]?.code ?? error.message,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		stored = held();
		steps.length = 0;
		({ waiting, notices } = contactNoticesInMemory({ notifications, customers, audit }));
	});

	it('saves a mobile as the number read from it, and refuses one that can’t be read', async () => {
		await service().changeSignInAddress('cus_1', { phone: '+44 07700 900123' }, ACTOR);
		expect(customers.changeSignInAddress.mock.lastCall?.[1]).toEqual({
			phone: { from: '+91 98300 12345', to: '+447700900123' },
		});
		customers.findById.mockResolvedValueOnce(held({ phone: null }));
		await service().changeSignInAddress('cus_1', { phone: '+4407700900123' }, ACTOR);
		expect(customers.changeSignInAddress.mock.lastCall?.[1]).toMatchObject({ phone: { to: '+447700900123' } });
		for (const phone of ['+12', ' '])
			expect(await codeOf(service().changeSignInAddress('cus_1', { phone }, ACTOR))).toBe(
				'phone_number_is_invalid',
			);
		expect(customers.changeSignInAddress).toHaveBeenCalledTimes(2);
	});

	it('writes both with one record, ends every way in with it and after it, stops offers there and warns the old details', async () => {
		const after = await service().changeSignInAddress(
			'cus_1',
			{ email: ' New@Example.test ', phone: ' +919000000001 ' },
			ACTOR,
		);
		expect(after).toMatchObject({ email: 'new@example.test', phone: '+919000000001' });
		expect(steps).toEqual(['step begun', 'written', 'sessions ended', 'step saved', 'sessions ended']);
		expect(countries.refuseMobile).toHaveBeenCalledWith('+919000000001', 'phone', '+91 98300 12345');
		const [entry, context] = audit.append.mock.calls[0] as [AuditLog, unknown];
		expect(context).toEqual({ session: 'tx' });
		expect(entry).toMatchObject({ action: 'customer.contact.change', actorUserId: 'adm_1', targetUserId: 'cus_1' });
		expect(entry.diffs).toEqual([
			{ field: 'email', before: 'old@example.test', after: 'new@example.test' },
			{ field: 'phone', before: '+91 98300 12345', after: '+919000000001' },
		]);
		expect(consents.contactChanged.mock.calls).toEqual([
			['cus_1', 'email', 'new@example.test'],
			['cus_1', 'sms', '+919000000001'],
		]);
		// Each goes to what the account held before, never to the new address.
		expect(notifications.send.mock.calls.map(([message]) => [message['channel'], message['destination']])).toEqual([
			['email', 'old@example.test'],
			['sms', '+91 98300 12345'],
			['email', 'old@example.test'],
		]);
		// Each once, whoever sends it.
		expect(notifications.send.mock.calls.map(([message]) => message['idempotencyKey'])).toEqual(
			['email:email', 'phone:sms', 'phone:email'].map((which) => `contact_change:${entry.id}:${which}`),
		);
		expect(waiting.rows.size).toBe(0);
	});

	it('leaves the warning for another copy when this one stops after the change, and warns what the account held', async () => {
		const stopped = vi.spyOn(notices, 'send').mockResolvedValue(undefined);
		await service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		stopped.mockRestore();
		const [row] = waiting.rows.values();
		expect(JSON.stringify(row)).not.toContain('example.test');
		waiting.rows.forEach((one) => (one.heldUntil = 0));
		// By now the account holds the new address.
		customers.findById.mockResolvedValueOnce(held({ email: 'new@example.test' }));
		expect(await waiting.service.round(wholeRound)).toBe('finished 1');
		expect(notifications.send.mock.calls.map(([message]) => message['destination'])).toEqual(['old@example.test']);
	});

	it('warns nobody of a change the edit log does not know', async () => {
		audit.findById.mockResolvedValueOnce(undefined);
		await service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		expect(notifications.send).not.toHaveBeenCalled();
		expect(waiting.rows.size).toBe(0);
	});

	it('changes one alone, and keeps the change when the warning cannot be delivered', async () => {
		notifications.send.mockRejectedValue(new Error('bounced'));
		await service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		expect((audit.append.mock.lastCall?.[0] as AuditLog).diffs.map((diff) => diff.field)).toEqual(['email']);
		expect(consents.contactChanged).toHaveBeenCalledTimes(1);
		await service({ consents: null, countries: null }).changeSignInAddress(
			'cus_1',
			{ phone: '+919000000001' },
			ACTOR,
		);
		expect((audit.append.mock.lastCall?.[0] as AuditLog).diffs.map((diff) => diff.field)).toEqual(['phone']);
		expect(customers.findByEmail).toHaveBeenCalledTimes(1);
		await service({ consents: null }).changeSignInAddress('cus_1', { email: 'other@example.test' }, ACTOR);
		expect(consents.contactChanged).toHaveBeenCalledTimes(1);
		notifications.send.mockResolvedValue({ status: 'sent' });
	});

	it('names a customer nobody told, by what there is, with both changes as one row', async () => {
		notifications.send.mockResolvedValue({ status: 'failed' });
		await service().changeSignInAddress('cus_1', { email: 'new@example.test', phone: '+919000000001' }, ACTOR);
		const names = async (over: Partial<Customer>) => {
			customers.findById.mockResolvedValueOnce({ ...stored, ...over });
			return (await notices.worklistRows()).map(({ params }) => [params['name'], params['what']]);
		};
		expect(await names({})).toEqual([]);
		for (let tries = 1; tries < 5; tries += 1) {
			waiting.rows.forEach((one) => (one.heldUntil = 0));
			await waiting.service.round(wholeRound);
		}
		expect(await names({})).toEqual([['Asha', 'both']]);
		expect(await names({ displayName: undefined })).toEqual([['new@example.test', 'both']]);
		expect(await names({ displayName: undefined, email: undefined })).toEqual([['+919000000001', 'both']]);
		expect(await names({ displayName: undefined, email: undefined, phone: undefined })).toEqual([['', 'both']]);
		notifications.send.mockResolvedValue({ status: 'sent' });
	});

	it('does nothing for the same details written another way', async () => {
		const same = { email: 'OLD@example.test', phone: '+919830012345' };
		expect(await service().changeSignInAddress('cus_1', same, ACTOR)).toEqual(held());
		// Nor is one saved as it was typed, with the 0 dialled at home: a changed name signs nobody out.
		const british = held({ phone: '+4407700900123' });
		customers.findById.mockResolvedValueOnce(british);
		expect(await service().changeSignInAddress('cus_1', { phone: '+447700900123' }, ACTOR)).toEqual(british);
		expect(await service().changeSignInAddress('cus_1', {}, ACTOR)).toEqual(held());
		expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
	});

	describe('with the rest of its form', () => {
		const COPY = '2026-12-31T10:00:00.000Z';
		const rest = (
			expectedUpdatedAt: string | null,
			save = vi.fn(async () => held({ displayName: 'Asha Roy' })),
		) => ({
			expectedUpdatedAt,
			save: vi.fn(async () => {
				steps.push('rest saved');
				return save();
			}),
		});

		it('saves it in the same step, before the address moves, and alone when no address changes', async () => {
			customers.findById.mockResolvedValue(held({ updatedAt: COPY }));
			const both = rest(COPY);
			const after = await service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR, both);
			expect(after.email).toBe('new@example.test');
			expect(steps.slice(0, 3)).toEqual(['step begun', 'rest saved', 'written']);
			steps.length = 0;
			const alone = await service().changeSignInAddress('cus_1', {}, ACTOR, rest(COPY));
			expect(alone.displayName).toBe('Asha Roy');
			expect(steps).toEqual(['step begun', 'rest saved', 'step saved']);
			customers.findById.mockImplementation(async () => held());
		});

		it('is refused when somebody saved the customer since the form was filled, with nothing written', async () => {
			const form = rest(COPY);
			// As the step reads them: saved since, and gone.
			for (const now of [held({ updatedAt: '2026-12-31T10:05:00.000Z' }), null]) {
				customers.findById.mockResolvedValueOnce(held({ updatedAt: COPY })).mockResolvedValueOnce(now);
				const change = service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR, form);
				expect(await codeOf(change)).toBe('stale_revision');
			}
			expect([form.save.mock.calls, customers.changeSignInAddress.mock.calls]).toEqual([[], []]);
			expect(notifications.send).not.toHaveBeenCalled();
			// One that was never saved since its import has no time of its own, and the form says so too.
			expect((await service().changeSignInAddress('cus_1', {}, ACTOR, rest(null))).displayName).toBe('Asha Roy');
		});
	});

	it('is refused for no account, a closed one, an address somebody else holds, and where nobody can be warned', async () => {
		const change = () => service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		customers.findById.mockResolvedValueOnce(null);
		expect(await codeOf(change())).toBe('customer_not_found');
		customers.findById.mockResolvedValueOnce(held({ status: 'deleted' }));
		expect(await codeOf(change())).toBe('customer_not_found');
		customers.findByEmail.mockResolvedValueOnce({ id: 'cus_2' });
		expect(await codeOf(change())).toBe('customer_identifier_taken');
		const silent = service({ notices: null });
		expect(await codeOf(silent.changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR))).toBe(
			'customer_contact_change_unavailable',
		);
		expect(customers.changeSignInAddress).not.toHaveBeenCalled();
		// The account itself holding it already (its proof still pending) is no reason to refuse.
		customers.findByEmail.mockResolvedValueOnce({ id: 'cus_1' });
		expect(await codeOf(change())).toBe('saved');
	});

	it('says an address was taken in the same moment, and passes any other failure on', async () => {
		customers.changeSignInAddress.mockRejectedValueOnce(new DuplicateIdentifierError('email'));
		const change = () => service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		expect(await codeOf(change())).toBe('customer_identifier_taken');
		customers.changeSignInAddress.mockRejectedValueOnce(new Error('the database did not answer'));
		expect(await codeOf(change())).toBe('the database did not answer');
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('leaves the record and the warning to the save that moved it first, and answers what the account holds now', async () => {
		const now = held({ email: 'theirs@example.test' });
		const change = () => service().changeSignInAddress('cus_1', { email: 'new@example.test' }, ACTOR);
		for (const [current, answer] of [
			[now, 'saved'],
			[null, 'customer_not_found'],
			[held({ status: 'deleted' }), 'customer_not_found'],
		] as const) {
			customers.changeSignInAddress.mockResolvedValueOnce(null);
			customers.findById.mockResolvedValueOnce(held()).mockResolvedValueOnce(current);
			expect(await codeOf(change())).toBe(answer);
		}
		customers.changeSignInAddress.mockResolvedValueOnce(null);
		customers.findById.mockResolvedValueOnce(held()).mockResolvedValueOnce(now);
		expect(await change()).toBe(now);
		expect(audit.append).not.toHaveBeenCalled();
		expect(notifications.send).not.toHaveBeenCalled();
	});
});
