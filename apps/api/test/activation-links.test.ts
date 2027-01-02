import type { Customer } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { activationLinksInMemory } from './activation-links-copy';
import { wholeRound } from './waiting-messages-copy';

const CUSTOMER = {
	id: 'cus_1',
	email: 'riya@example.test',
	phone: '+919876543210',
	displayName: 'Riya Sen',
	status: 'pending',
} as Customer;
const MINUTE = 60_000;

describe('the link that turns on an account staff made', () => {
	const send = vi.fn(async () => ({
		status: 'sent' as 'sent' | 'queued',
		providerMessageId: null,
		outboxEntryId: 'o',
	}));
	let customer: Customer | null;
	let made: ReturnType<typeof activationLinksInMemory>;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T06:00:00.000Z') });
		customer = CUSTOMER;
		send.mockClear();
		made = activationLinksInMemory(
			{ notifications: { send }, customers: { findById: async () => customer } },
			'https://shop.example',
		);
		return () => vi.useRealTimers();
	});
	/** The copy that made the links stopped before it sent them: another one's round, once its hold ran out. */
	const roundOfAnotherCopy = async () => {
		vi.setSystemTime(Date.now() + 2 * MINUTE);
		await made.waiting.service.round(wholeRound);
	};
	const link = (channel: 'email' | 'sms' | 'whatsapp' = 'email') => made.links.make(CUSTOMER, [channel], {});

	it('is the same whichever copy sends it, and its row holds no address and no link', async () => {
		const [message] = await link();
		expect(message).toMatchObject({ kind: 'customer_activation', recordId: 'cus_1', about: { channel: 'email' } });
		expect(JSON.stringify(message)).not.toContain('riya');
		const [stored] = [...made.rows.values()];
		await roundOfAnotherCopy();
		expect(send).toHaveBeenCalledExactlyOnceWith({
			channel: 'email',
			category: 'transactional',
			templateKey: 'customer_activation',
			destination: 'riya@example.test',
			userId: 'cus_1',
			variables: {
				activate_url: `https://shop.example/auth/activate?token=today-${stored?.id}`,
				token: `today-${stored?.id}`,
				name: 'Riya',
			},
			idempotencyKey: message?.id,
		});
		expect(made.waiting.rows.size).toBe(0);
	});

	it('goes by the channel staff picked, and proves the mobile by WhatsApp as by SMS', async () => {
		await link('whatsapp');
		expect([...made.rows.values()]).toMatchObject([{ channel: 'sms', sentTo: '+919876543210' }]);
		await roundOfAnotherCopy();
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ channel: 'whatsapp', destination: '+919876543210' }),
		);
	});

	it('is made again with the key of its day when the key was changed in between', async () => {
		await link();
		made.keys.unshift('tomorrow');
		await roundOfAnotherCopy();
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				variables: expect.objectContaining({ token: expect.stringMatching(/^today-/) }),
			}),
		);
	});

	it('is not sent once it can do nothing', async () => {
		const nothingGoes = async (change: () => unknown) => {
			customer = CUSTOMER;
			await link();
			await change();
			await roundOfAnotherCopy();
			expect(send).not.toHaveBeenCalled();
			expect(made.waiting.rows.size).toBe(0);
			made.rows.clear();
		};
		const row = () => [...made.rows.values()][0] as { consumedAt: string | null; usableUntil: string | null };
		await nothingGoes(() => (row().consumedAt = new Date().toISOString()));
		// A newer link ended it.
		await nothingGoes(() => (row().usableUntil = new Date().toISOString()));
		await nothingGoes(() => made.rows.clear());
		await nothingGoes(() => (customer = null));
		await nothingGoes(() => (customer = { ...CUSTOMER, status: 'active' }));
		await nothingGoes(() => (customer = { ...CUSTOMER, status: 'deleted' }));
		await nothingGoes(() => (customer = { ...CUSTOMER, email: 'corrected@example.test' }));
		// Staff disabled the account, which ends every link its customer holds.
		await nothingGoes(() => made.links.end('cus_1'));
	});

	it('reads "expired" once it is ended, and so does "verify your email"', async () => {
		await link();
		await made.links.end('cus_1');
		const now = new Date().toISOString();
		expect([...made.rows.values()]).toMatchObject([{ consumedAt: null, usableUntil: now }]);
		expect(made.verifications.expireAllForUser).toHaveBeenCalledExactlyOnceWith('cus_1', now);
	});

	it('stays on the list while another copy sends it', async () => {
		const messages = await link();
		send.mockResolvedValueOnce({ status: 'queued', providerMessageId: null, outboxEntryId: 'o' });
		await made.links.send(messages);
		expect(made.waiting.rows.size).toBe(1);
		await made.links.send(messages);
		expect(made.waiting.rows.size).toBe(0);
	});
});
