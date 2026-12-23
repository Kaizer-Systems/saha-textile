import { Coupon } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { NewsletterService } from '../src/consent/newsletter.service';
import { CONSENT_CONFIG, consentHarness, customerFixture } from './consent-memory';

const meta = { ip: '1.2.3.4', userAgent: 'Browser', locale: 'en' as const, requestKey: null };
const code = async (work: Promise<unknown>) =>
	((await work.catch((error: unknown) => error)) as { response?: { issues?: Array<{ code: string }> } }).response
		?.issues?.[0]?.code;

const welcome = (over: Partial<Coupon> = {}) =>
	Coupon.parse({
		id: 'cpn_w',
		code: 'WELCOME5',
		title: 'Welcome',
		kind: 'percentOff',
		value: 5,
		capINR: 500,
		audience: { kind: 'firstOrder' },
		validUntil: '2027-03-31T18:29:59.000Z',
		newsletterWelcome: true,
		...over,
	});

function harness(coupon: Coupon | null = welcome()) {
	const h = consentHarness();
	const coupons = { findWelcome: vi.fn(async () => coupon) };
	const notifications = { send: vi.fn(async (_message: unknown) => ({ status: 'sent' })) };
	const newsletter = new NewsletterService(
		h.service,
		h.links,
		h.store,
		h.customers as never,
		coupons,
		notifications as never,
		h.transactions as never,
		CONSENT_CONFIG as never,
	);
	const confirmToken = () => {
		const calls = notifications.send.mock.calls as unknown as Array<[{ variables: { confirm_url: string } }]>;
		const url = calls.at(-1)?.[0].variables.confirm_url as string;
		return new URL(url).searchParams.get('confirm') as string;
	};
	return { ...h, newsletter, coupons, notifications, confirmToken };
}

describe('the newsletter for guests (consent brief, 23 Dec 2026)', () => {
	it('answers "check your email" and sends a confirm link; nothing is on until the tap', async () => {
		const h = harness();
		expect(await h.newsletter.subscribe({ email: ' Riya@Example.com ' }, null, meta)).toEqual({
			status: 'check_email',
		});
		const record = await h.store.findByGuestEmail('riya@example.com');
		expect(record?.email.state).toBe('waiting');
		expect(record?.expireAt).not.toBeNull();
		expect(h.notifications.send).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: 'email',
				category: 'transactional',
				templateKey: 'newsletter_confirm',
				destination: 'riya@example.com',
				variables: expect.objectContaining({ has_welcome_coupon: true }),
			}),
		);
		const confirmed = await h.newsletter.confirm(h.confirmToken(), meta);
		expect(confirmed).toEqual({
			status: 'confirmed',
			maskedEmail: 'ri•••@example.com',
			coupon: {
				code: 'WELCOME5',
				kind: 'percentOff',
				value: 5,
				capINR: 500,
				minOrderINR: 0,
				firstOrderOnly: true,
				validUntil: '2027-03-31T18:29:59.000Z',
			},
			couponEnded: false,
		});
		expect((await h.store.findByGuestEmail('riya@example.com'))?.email.state).toBe('on');
		expect([...h.store.events.values()].at(-1)).toMatchObject({
			source: 'newsletter_confirm',
			wording: { key: 'newsletter_box' },
		});
		expect(h.notifications.send.mock.calls[0]?.[0]).not.toHaveProperty('idempotencyKey');
		// The same request again sends once: it carries the request's key.
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, { ...meta, requestKey: 'rk' });
		expect(h.notifications.send).toHaveBeenLastCalledWith(
			expect.objectContaining({ idempotencyKey: expect.stringMatching(/^newsletter_confirm:mc_.+:rk$/) }),
		);
		// Opened again within its days: "You're already on the list", with the coupon again.
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('already');
	});

	it('asks again: a waiting guest’s wait starts over; a confirmed guest gets the link again', async () => {
		const h = harness(null);
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		const first = (await h.store.findByGuestEmail('g@example.com'))?.expireAt as string;
		vi.useFakeTimers({ now: Date.now() + 86_400_000, toFake: ['Date'] });
		try {
			await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		} finally {
			vi.useRealTimers();
		}
		expect(Date.parse((await h.store.findByGuestEmail('g@example.com'))?.expireAt as string)).toBeGreaterThan(
			Date.parse(first),
		);
		expect(h.notifications.send).toHaveBeenLastCalledWith(
			expect.objectContaining({ variables: expect.objectContaining({ has_welcome_coupon: false }) }),
		);
		await h.newsletter.confirm(h.confirmToken(), meta);
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		expect(h.notifications.send).toHaveBeenCalledTimes(3);
		expect([...h.store.events.values()].filter((row) => row.action === 'waiting')).toHaveLength(1);
	});

	it('gives the same answer for an address with an account, and confirms for that account', async () => {
		const h = harness();
		h.customers.add(customerFixture());
		expect(await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta)).toEqual({
			status: 'check_email',
		});
		expect(await h.store.findByGuestEmail('riya@example.com')).toBeNull();
		const result = await h.newsletter.confirm(h.confirmToken(), meta);
		expect(result.status).toBe('confirmed');
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('on');
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('already');
		// The account's email has changed since, or the account is gone: the link no longer works.
		const token = h.confirmToken();
		h.customers.add(customerFixture({ email: 'new@example.com' }));
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		h.customers.add(customerFixture({ status: 'deleted' }));
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		h.customers.rows.clear();
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
	});

	it('moves a guest’s yes to the account that signed up with the email before the tap', async () => {
		const h = harness();
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
		const guest = await h.store.findByGuestEmail('riya@example.com');
		h.customers.add(customerFixture());
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('confirmed');
		expect(await h.store.findById(guest?.id as string)).toBeNull();
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('on');
	});

	it('reads a joined guest’s link as already on the list, and refuses an old link after a stop', async () => {
		const h = harness();
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
		const token = h.confirmToken();
		await h.newsletter.confirm(token, meta);
		const guest = (await h.store.findByGuestEmail('riya@example.com'))!;
		// The guest signed up: the record is the account's now.
		h.customers.add(customerFixture());
		h.store.records.set(guest.id, { ...guest, customerId: 'cus_1', guestEmail: null });
		expect((await h.newsletter.confirm(token, meta)).status).toBe('already');
		// Stopped since: an old confirm link never turns offers back on.
		h.customers.rows.clear();
		h.store.records.set(guest.id, { ...guest, email: { ...guest.email, state: 'off' } });
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		// The account is gone.
		h.store.records.set(guest.id, { ...guest, customerId: 'cus_gone', guestEmail: null });
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		h.customers.add(customerFixture({ id: 'cus_no_email', email: null }));
		h.store.records.set(guest.id, { ...guest, customerId: 'cus_no_email', guestEmail: null });
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		h.store.records.set(guest.id, { ...guest, customerId: null, guestEmail: null });
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		h.store.records.clear();
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
	});

	it('says when the coupon the email promised has ended, and refuses broken or run-out links', async () => {
		const h = harness();
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		h.coupons.findWelcome.mockResolvedValue(welcome({ enabled: false }));
		const result = await h.newsletter.confirm(h.confirmToken(), meta);
		expect(result).toMatchObject({ coupon: null, couponEnded: true });
		expect(await code(h.newsletter.confirm('broken', meta))).toBe('newsletter_link_invalid');
		const token = h.confirmToken();
		vi.useFakeTimers({ now: Date.now() + 8 * 86_400_000, toFake: ['Date'] });
		try {
			expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_expired');
		} finally {
			vi.useRealTimers();
		}
		const stop = h.links.sign({ kind: 'stop', recordId: 'mc', channel: 'email', fingerprint: 'f' });
		expect(await code(h.newsletter.confirm(stop, meta))).toBe('newsletter_link_invalid');
	});

	it('turns email offers on at once when signed in: no email, no coupon', async () => {
		const h = harness();
		h.customers.add(customerFixture());
		expect(await h.newsletter.subscribe({ email: 'typed@example.com' }, 'cus_1', meta)).toEqual({
			status: 'subscribed',
		});
		expect((await h.store.findByCustomer('cus_1'))?.email).toMatchObject({
			state: 'on',
			address: 'riya@example.com',
		});
		expect(h.notifications.send).not.toHaveBeenCalled();
		h.customers.add(customerFixture({ id: 'cus_2', email: null }));
		expect(await code(h.newsletter.subscribe({}, 'cus_2', meta))).toBe('newsletter_no_email');
		expect(await code(h.newsletter.subscribe({}, 'cus_missing', meta))).toBe('newsletter_no_email');
		expect(await code(h.newsletter.subscribe({}, null, meta))).toBe('newsletter_no_email');
		expect(
			await code(h.newsletter.subscribe({ email: 'a@x.in', wording: { date: '2020-01-01' } }, null, meta)),
		).toBe('consent_wording_unknown');
	});
});
