import { ConsentRecordTakenError, emptyOfferRecord } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { consentHarness, customerFixture } from './consent-memory';

const meta = { ip: '1.2.3.4', userAgent: 'Browser', locale: 'en' as const, requestKey: 'k1' };
const bare = { locale: 'bn' as const };
const code = async (work: Promise<unknown>) =>
	((await work.catch((error: unknown) => error)) as { response?: { issues?: Array<{ code: string }> } }).response
		?.issues?.[0]?.code;

describe('Account › Notifications', () => {
	it('shows both switches off with no record, then saves one switch at once in that row’s words', async () => {
		const h = consentHarness();
		h.customers.add(customerFixture());
		expect(await h.service.accountView('cus_1')).toEqual({
			email: { on: false, address: 'riya@example.com', since: null, source: null },
			sms: { on: false, address: '+919876543210', since: null, source: null },
		});
		const view = await h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, meta);
		expect(view.sms).toMatchObject({ on: true, address: '+919876543210', source: 'account' });
		expect(view.email.source).toBeNull();
		const [event] = [...h.store.events.values()];
		expect(event).toMatchObject({
			channels: ['sms'],
			action: 'on',
			source: 'account',
			wording: { key: 'account_sms', locale: 'en', text: 'Send me offers by SMS' },
			requestKey: 'account:cus_1:k1',
		});
		expect(event?.ipHash).toMatch(/^[0-9a-f]{64}$/);
		expect(event?.userAgentHash).toMatch(/^[0-9a-f]{64}$/);
		// The same request again writes nothing more.
		await h.service.setFromAccount('cus_1', { channel: 'sms', on: false }, meta);
		expect(h.store.events.size).toBe(1);
		// The email row, in Bengali, with the version shown, without hashes or a request key.
		await h.service.setFromAccount('cus_1', { channel: 'email', on: true, wording: { date: '2026-12-23' } }, bare);
		const email = [...h.store.events.values()].find((row) => row.channels[0] === 'email');
		expect(email).toMatchObject({ ipHash: null, userAgentHash: null, requestKey: null, wording: { locale: 'bn' } });
		expect(await h.service.offersOf('cus_1')).toEqual({ email: true, sms: true });
		expect(await h.service.offersOf('cus_none')).toEqual({ email: false, sms: false });
	});

	it('turns a switch on for the address its row showed, and saves nothing when the account has another by now', async () => {
		const h = consentHarness();
		h.customers.add(customerFixture({ email: 'new@example.com' }));
		const yes = { channel: 'email' as const, on: true, address: 'riya@example.com' };
		expect((await h.service.setFromAccount('cus_1', yes, meta)).email).toEqual({
			on: false,
			address: 'new@example.com',
			since: null,
			source: null,
		});
		expect(h.store.records.size + h.store.events.size).toBe(0);
		expect((await h.service.setFromAccount('cus_1', { ...yes, address: 'new@example.com' }, meta)).email.on).toBe(
			true,
		);
		// A no is taken whatever the row showed, and is saved for the address the account has.
		await h.service.setFromAccount('cus_1', { ...yes, on: false }, bare);
		expect((await h.store.findByCustomer('cus_1'))?.email).toMatchObject({
			state: 'off',
			address: 'new@example.com',
		});
	});

	it('saves no yes for an account that is deleted at that moment', async () => {
		const h = consentHarness();
		h.customers.add(customerFixture());
		vi.spyOn(h.customers, 'hold').mockResolvedValueOnce(null);
		await h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare);
		expect(h.store.records.size).toBe(0);
	});

	it('refuses words it does not know, a switch with no address, and a customer who is gone', async () => {
		const h = consentHarness();
		h.customers.add(customerFixture({ phone: null }));
		h.customers.add(customerFixture({ id: 'cus_gone', status: 'deleted' }));
		expect(
			await code(
				h.service.setFromAccount(
					'cus_1',
					{ channel: 'email', on: true, wording: { date: '2020-01-01' } },
					bare,
				),
			),
		).toBe('consent_wording_unknown');
		expect(await code(h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare))).toBe(
			'offers_no_address',
		);
		// Turning off needs no address.
		await h.service.setFromAccount('cus_1', { channel: 'sms', on: false }, bare);
		expect((await h.service.accountView('cus_1')).sms.address).toBeNull();
		await expect(h.service.accountView('cus_gone')).rejects.toMatchObject({ status: 404 });
		await expect(h.service.accountView('cus_missing')).rejects.toMatchObject({
			status: 404,
			response: { issues: [{ code: 'customer_not_found' }] },
		});
	});
});

describe('the one write path', () => {
	it('applies a first write that lost the race to the record that won, and passes other failures on', async () => {
		const h = consentHarness();
		h.customers.add(customerFixture());
		const competitor = emptyOfferRecord({ customerId: 'cus_1' }, 'mc_other', '2026-12-23T06:00:00.000Z');
		const spy = vi.spyOn(h.store, 'save');
		// Another server makes the customer's record first: this write's insert loses, and its transaction rolls back.
		spy.mockRejectedValueOnce(new ConsentRecordTakenError());
		const find = vi.spyOn(h.store, 'findByCustomer');
		find.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
			h.store.records.set('mc_other', structuredClone(competitor));
			return structuredClone(competitor);
		});
		await h.service.setFromAccount('cus_1', { channel: 'email', on: true }, bare);
		expect([...h.store.records.keys()]).toEqual(['mc_other']);
		expect((await h.store.findById('mc_other'))?.email.state).toBe('on');

		spy.mockRejectedValueOnce(new Error('disk full'));
		await expect(h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare)).rejects.toThrow(
			'disk full',
		);
		spy.mockRejectedValueOnce(new ConsentRecordTakenError()).mockRejectedValueOnce(new Error('still full'));
		await expect(h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare)).rejects.toThrow(
			'still full',
		);
	});

	it('shares the write path with the newsletter', async () => {
		const h = consentHarness();
		const create = h.service.recordFor({ guestEmail: 'g@example.com' });
		const result = await h.service.writeRecord(
			() => h.store.findByGuestEmail('g@example.com'),
			create,
			() => ({
				channels: ['email'],
				action: 'waiting',
				source: 'newsletter_box',
				addresses: { email: 'g@example.com' },
			}),
		);
		expect(result?.record.guestEmail).toBe('g@example.com');
		expect(h.service.proofFor(bare, 'x')).toEqual({ ipHash: null, userAgentHash: null, requestKey: null });
		// Nothing to load and nothing to create: nothing is written.
		expect(
			await h.service.writeRecord(
				async () => null,
				null,
				() => null,
			),
		).toBeNull();
	});
});

describe('sign-up and activation', () => {
	it('reads the Terms and Privacy versions, and refuses ones that are not published or newer', async () => {
		const h = consentHarness();
		expect(await h.service.currentTerms()).toEqual({ terms: 3, privacy: 2 });
		expect(await h.service.termsShown(undefined)).toEqual({ terms: 3, privacy: 2 });
		expect(await h.service.termsShown({ terms: 2, privacy: 2 })).toEqual({ terms: 2, privacy: 2 });
		expect(await code(h.service.termsShown({ terms: 4, privacy: 2 }))).toBe('terms_version_unknown');
		expect(await code(h.service.termsShown({ terms: 3, privacy: 3 }))).toBe('terms_version_unknown');
		expect(await code(consentHarness({ terms: null }).service.currentTerms())).toBe('terms_version_unknown');
		expect(await code(consentHarness({ privacy: null }).service.currentTerms())).toBe('terms_version_unknown');
	});

	it('writes the terms row and, ticked, both switches in one row naming both, in the box’s words', async () => {
		const h = consentHarness();
		await h.service.afterAccountCreated({
			customer: customerFixture(),
			source: 'signup',
			terms: { terms: 3, privacy: 2 },
			offers: true,
			meta,
		});
		expect(h.terms.rows[0]).toMatchObject({
			customerId: 'cus_1',
			termsVersion: 3,
			privacyVersion: 2,
			source: 'signup',
			requestKey: 'signup:cus_1',
		});
		const [event] = [...h.store.events.values()];
		expect(event).toMatchObject({
			channels: ['email', 'sms'],
			source: 'signup',
			destinations: { email: 'riya@example.com', sms: '+919876543210' },
			wording: { key: 'offers_box', text: 'Send me offers by email and SMS.' },
		});
	});

	it('saves nothing for an empty box: off is the start', async () => {
		const h = consentHarness();
		await h.service.afterAccountCreated({
			customer: customerFixture({ email: null }),
			source: 'signup',
			terms: { terms: 3, privacy: 2 },
			offers: false,
			meta: bare,
		});
		expect(h.terms.rows).toHaveLength(1);
		expect(h.terms.rows[0]?.ipHash).toBeNull();
		expect(h.store.records.size).toBe(0);
	});

	it('joins a confirmed newsletter guest to the new account, and the box adds SMS without turning anything off', async () => {
		const h = consentHarness();
		const guest = await h.service.writeRecord(
			() => h.store.findByGuestEmail('riya@example.com'),
			h.service.recordFor({ guestEmail: 'riya@example.com' }),
			() => ({
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email: 'riya@example.com' },
			}),
		);
		await h.service.afterAccountCreated({
			customer: customerFixture({ id: 'cus_2' }),
			source: 'signup',
			terms: { terms: 3, privacy: 2 },
			offers: false,
			meta: bare,
		});
		const joined = await h.store.findByCustomer('cus_2');
		expect(joined).toMatchObject({
			id: guest?.record.id,
			guestEmail: null,
			expireAt: null,
			email: { state: 'on' },
		});

		const h2 = consentHarness();
		await h2.service.writeRecord(
			() => h2.store.findByGuestEmail('riya@example.com'),
			h2.service.recordFor({ guestEmail: 'riya@example.com' }),
			() => ({
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email: 'riya@example.com' },
			}),
		);
		await h2.service.afterAccountCreated({
			customer: customerFixture({ id: 'cus_3', phone: null }),
			source: 'signup',
			terms: { terms: 3, privacy: 2 },
			offers: true,
			offersWording: { date: '2026-12-23' },
			meta: bare,
		});
		const events = [...h2.store.events.values()].filter((row) => row.source === 'signup');
		expect(events[0]?.channels).toEqual(['sms']);
		expect(events[0]?.destinations.sms).toBeNull();
	});

	it('leaves a guest who only waits, and never joins a guest at activation', async () => {
		const h = consentHarness();
		await h.service.writeRecord(
			() => h.store.findByGuestEmail('riya@example.com'),
			h.service.recordFor({ guestEmail: 'riya@example.com' }),
			() => ({
				channels: ['email'],
				action: 'waiting',
				source: 'newsletter_box',
				addresses: { email: 'riya@example.com' },
			}),
		);
		await h.service.afterAccountCreated({
			customer: customerFixture(),
			source: 'signup',
			terms: { terms: 3, privacy: 2 },
			offers: false,
			meta: bare,
		});
		expect(await h.store.findByCustomer('cus_1')).toBeNull();
		await h.service.afterAccountCreated({
			customer: customerFixture({ id: 'cus_9' }),
			source: 'activation',
			terms: { terms: 3, privacy: 2 },
			offers: true,
			meta: bare,
		});
		expect((await h.store.findByCustomer('cus_9'))?.sms.state).toBe('on');
		await h.service.afterAccountCreated({
			customer: customerFixture({ id: 'cus_10', email: null }),
			source: 'activation',
			terms: { terms: 3, privacy: 2 },
			offers: true,
			meta: bare,
		});
		expect((await h.store.findByCustomer('cus_10'))?.email).toMatchObject({ state: 'on', address: null });
		expect(h.terms.rows.map((row) => row.source)).toEqual(['signup', 'activation', 'activation']);
	});
});

describe('contact changes, closed accounts and staff', () => {
	const on = async () => {
		const h = consentHarness();
		h.customers.add(customerFixture());
		await h.service.setFromAccount('cus_1', { channel: 'email', on: true }, bare);
		await h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare);
		return h;
	};

	it('turns a channel off when its address changes, naming the new address', async () => {
		const h = await on();
		await h.service.contactChanged('cus_1', 'email', 'new@example.com');
		const record = await h.store.findByCustomer('cus_1');
		expect(record?.email).toMatchObject({ state: 'off', address: 'new@example.com' });
		await h.service.contactChanged('cus_1', 'email', 'newer@example.com');
		await h.service.contactChanged('cus_none', 'sms', '+919800000000');
		expect([...h.store.events.values()].filter((row) => row.source === 'contact_change')).toHaveLength(1);
	});

	it('turns both off when an account is closed, once', async () => {
		const h = await on();
		await h.service.accountClosed('cus_1');
		await h.service.accountClosed('cus_1');
		const closed = [...h.store.events.values()].filter((row) => row.source === 'account_closed');
		expect(closed).toHaveLength(1);
		expect(closed[0]?.channels).toEqual(['email', 'sms']);
	});

	it('shows staff the switches and the history, and lets them stop, never start', async () => {
		const h = await on();
		const empty = consentHarness();
		empty.customers.add(customerFixture());
		expect(await empty.service.adminView('cus_1', { page: 1, pageSize: 20 })).toEqual({
			email: { state: 'off', address: 'riya@example.com', since: null, source: null },
			sms: { state: 'off', address: '+919876543210', since: null, source: null },
			history: [],
			total: 0,
		});
		const staff = { id: 'adm_1', name: 'Manager' };
		const after = await h.service.adminStop(
			'cus_1',
			{
				channels: ['sms'],
				how: 'phone',
				note: 'Asked on the phone',
				requestKey: '3f9c5d34-37c8-4f33-9f40-6a1f7f1b2c11',
			},
			staff,
			{ page: 1, pageSize: 20 },
		);
		expect(after.sms).toMatchObject({ state: 'off', source: 'admin' });
		expect(after.email).toMatchObject({ state: 'on', source: 'account' });
		expect(after.history.find((row) => row.source === 'admin')).toMatchObject({
			source: 'admin',
			admin: { staffId: 'adm_1', staffName: 'Manager', how: 'phone', note: 'Asked on the phone' },
		});
		expect(after.total).toBe(3);
		// Already off cannot be stopped again; an empty note is no note.
		await h.service.adminStop('cus_1', { channels: ['sms'], how: 'email' }, staff, { page: 1, pageSize: 20 });
		await h.service.adminStop('cus_1', { channels: ['email'], how: 'store', note: '' }, staff, {
			page: 1,
			pageSize: 20,
		});
		const last = [...h.store.events.values()].at(-1);
		expect(last).toMatchObject({ admin: { note: null }, requestKey: null });
		// A history row since removed leaves the switch's source unknown.
		h.store.events.clear();
		expect((await h.service.adminView('cus_1', { page: 1, pageSize: 20 })).email.source).toBeNull();
		await expect(
			h.service.adminStop('cus_x', { channels: ['sms'], how: 'phone' }, staff, { page: 1, pageSize: 20 }),
		).rejects.toMatchObject({ status: 404 });
	});
});

describe('the personal links', () => {
	const harness = async (both = true) => {
		const h = consentHarness();
		h.customers.add(customerFixture());
		await h.service.setFromAccount('cus_1', { channel: 'email', on: true }, bare);
		if (both) await h.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare);
		const record = (await h.store.findByCustomer('cus_1'))!;
		const link = (channel: 'email' | 'sms', to: string) =>
			new URL(h.service.stopLink(record, channel, to, 'en')).searchParams.get('stop') as string;
		return { ...h, record, email: link('email', 'riya@example.com'), sms: link('sms', '+919876543210') };
	};

	it('makes a stop link on the shop’s /offers page that names no address', async () => {
		const h = await harness();
		const url = h.service.stopLink(h.record, 'email', 'riya@example.com', 'bn');
		expect(url.startsWith('https://shop.example/bn/offers?stop=')).toBe(true);
		expect(url).not.toContain('riya');
	});

	it('says what a link would stop: a choice with both on, Confirm with one, already off, part-hidden', async () => {
		const h = await harness();
		expect(await h.service.linkStatus(h.email)).toEqual({
			state: 'choose',
			channel: 'email',
			maskedAddress: 'ri•••@example.com',
			guest: false,
		});
		expect((await h.service.linkStatus(h.sms)).maskedAddress).toBe('+91 ••••• •3210');
		const one = await harness(false);
		expect((await one.service.linkStatus(one.email)).state).toBe('confirm');
		expect((await one.service.linkStatus(one.sms)).state).toBe('already_off');
	});

	it('refuses a broken link, one for a record that is gone, and one for an address since changed', async () => {
		const h = await harness();
		expect(await code(h.service.linkStatus('broken'))).toBe('offers_link_invalid');
		const undo = await h.service.stopByLink({ token: h.email, scope: 'channel' }, bare);
		expect(await code(h.service.linkStatus(undo.undoToken as string))).toBe('offers_link_invalid');
		h.customers.add(customerFixture({ email: 'new@example.com' }));
		expect(await code(h.service.linkStatus(h.email))).toBe('offers_link_invalid');
		h.customers.add(customerFixture({ status: 'deleted' }));
		expect(await code(h.service.linkStatus(h.sms))).toBe('offers_link_invalid');
		h.customers.rows.clear();
		expect(await code(h.service.linkStatus(h.sms))).toBe('offers_link_invalid');
		h.store.records.clear();
		expect(await code(h.service.linkStatus(h.email))).toBe('offers_link_invalid');
	});

	it('stops this channel only or all offers, in the words of the choice, and Undo restores exactly that', async () => {
		const h = await harness();
		const stopped = await h.service.stopByLink({ token: h.email, scope: 'channel' }, meta);
		expect(stopped.stopped).toEqual(['email']);
		expect([...h.store.events.values()].at(-1)).toMatchObject({
			source: 'email_link',
			wording: { key: 'stop_email_only' },
			requestKey: `stop:${h.record.id}:k1`,
		});
		const restored = await h.service.undo(stopped.undoToken as string, bare);
		expect(restored.restored).toEqual(['email']);
		expect([...h.store.events.values()].at(-1)).toMatchObject({ source: 'link_undo', wording: { key: 'undo' } });
		// Undo again: those offers have changed since (Undo turned them back on).
		expect(await code(h.service.undo(stopped.undoToken as string, bare))).toBe('offers_undo_stale');

		const all = await h.service.stopByLink({ token: h.sms, scope: 'all' }, bare);
		expect(all.stopped).toEqual(['email', 'sms']);
		expect([...h.store.events.values()].at(-1)?.wording?.key).toBe('stop_all');
		expect(await h.service.stopByLink({ token: h.sms, scope: 'all' }, bare)).toEqual({
			stopped: [],
			undoToken: null,
		});
		expect((await h.service.undo(all.undoToken as string, bare)).restored).toEqual(['email', 'sms']);
	});

	it('uses the SMS choice’s words, and the plain words with no choice', async () => {
		const h = await harness();
		await h.service.stopByLink({ token: h.sms, scope: 'channel' }, bare);
		expect([...h.store.events.values()].at(-1)?.wording?.key).toBe('stop_sms_only');
		await h.service.stopByLink({ token: h.email, scope: 'channel' }, bare);
		expect([...h.store.events.values()].at(-1)?.wording?.key).toBe('stop_email');
		const one = await harness(false);
		await one.service.setFromAccount('cus_1', { channel: 'email', on: false }, bare);
		await one.service.setFromAccount('cus_1', { channel: 'sms', on: true }, bare);
		await one.service.stopByLink({ token: one.sms, scope: 'channel' }, bare);
		expect([...one.store.events.values()].at(-1)?.wording?.key).toBe('stop_sms');
	});

	it('refuses an Undo that is broken, of another kind, for a record gone, or for an address since changed', async () => {
		const h = await harness();
		const { undoToken } = await h.service.stopByLink({ token: h.email, scope: 'channel' }, bare);
		expect(await code(h.service.undo('broken', bare))).toBe('offers_link_invalid');
		expect(await code(h.service.undo(h.email, bare))).toBe('offers_link_invalid');
		h.customers.add(customerFixture({ email: 'new@example.com' }));
		expect(await code(h.service.undo(undoToken as string, bare))).toBe('offers_undo_stale');
		h.store.records.clear();
		expect(await code(h.service.undo(undoToken as string, bare))).toBe('offers_undo_stale');
	});

	it('turns nothing back on for an address changed at that very moment, and restores the other channel', async () => {
		const h = await harness();
		const moved = customerFixture({ email: 'new@example.com' });
		const email = await h.service.stopByLink({ token: h.email, scope: 'channel' }, bare);
		const hold = vi.spyOn(h.customers, 'hold');
		hold.mockResolvedValueOnce(moved);
		expect(await code(h.service.undo(email.undoToken as string, bare))).toBe('offers_undo_stale');
		hold.mockResolvedValueOnce(moved);
		expect(await code(h.service.resume(h.email, bare))).toBe('offers_link_invalid');
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('off');

		await h.service.resume(h.email, bare);
		const all = await h.service.stopByLink({ token: h.email, scope: 'all' }, bare);
		hold.mockResolvedValueOnce(moved);
		expect(await h.service.undo(all.undoToken as string, bare)).toEqual({ restored: ['sms'] });
		vi.spyOn(h.store, 'save').mockRejectedValueOnce(new Error('disk full'));
		await expect(h.service.resume(h.email, bare)).rejects.toThrow('disk full');
	});

	it('restores nothing when the offers changed between the check and the write', async () => {
		const h = await harness();
		const { undoToken } = await h.service.stopByLink({ token: h.email, scope: 'channel' }, bare);
		const findById = h.store.findById.bind(h.store);
		vi.spyOn(h.store, 'findById')
			.mockImplementationOnce(findById)
			.mockImplementationOnce(async (id) => {
				const row = (await findById(id))!;
				return { ...row, email: { ...row.email, eventId: 'mce_since' } };
			});
		expect(await h.service.undo(undoToken as string, bare)).toEqual({ restored: [] });
	});

	it('turns a channel back on from its own link, and stops email from a mail app’s one-click', async () => {
		const h = await harness(false);
		expect((await h.service.resume(h.sms, meta)).restored).toEqual(['sms']);
		expect([...h.store.events.values()].at(-1)).toMatchObject({
			source: 'sms_link',
			wording: { key: 'turn_back_on' },
		});
		expect((await h.service.resume(h.sms, bare)).restored).toEqual([]);
		await h.service.oneClick(h.email);
		expect([...h.store.events.values()].at(-1)).toMatchObject({
			source: 'mail_app',
			wording: null,
			channels: ['email'],
		});
		expect(await code(h.service.oneClick(h.sms))).toBe('offers_link_invalid');
	});

	it('opens a guest’s email link, which never offers a choice', async () => {
		const h = consentHarness();
		const guest = await h.service.writeRecord(
			async () => null,
			h.service.recordFor({ guestEmail: 'g@example.com' }),
			() => ({
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email: 'g@example.com' },
			}),
		);
		const record = guest!.record;
		const token = new URL(h.service.stopLink(record, 'email', 'g@example.com', 'en')).searchParams.get(
			'stop',
		) as string;
		expect(await h.service.linkStatus(token)).toMatchObject({ state: 'confirm', guest: true });
		const sms = new URL(h.service.stopLink(record, 'sms', '+919800000000', 'en')).searchParams.get(
			'stop',
		) as string;
		expect(await code(h.service.linkStatus(sms))).toBe('offers_link_invalid');
	});
});

describe('who an offer goes to', () => {
	it('pages through records with offers on, skipping accounts that cannot get them and guests who have an account', async () => {
		const h = consentHarness();
		const now = '2026-12-23T06:00:00.000Z';
		// 201 customers with email on, so the list takes two pages.
		for (let n = 0; n < 201; n += 1) {
			const id = `cus_${String(n).padStart(3, '0')}`;
			h.customers.add(customerFixture({ id, email: `${id}@example.com` }));
			const record = emptyOfferRecord({ customerId: id }, `mc_${String(n).padStart(3, '0')}`, now);
			record.email = { state: 'on', since: now, address: `${id}@example.com`, eventId: 'e' };
			h.store.records.set(record.id, record);
		}
		h.customers.add(customerFixture({ id: 'cus_000', email: 'cus_000@example.com', status: 'disabled' }));
		h.customers.add(customerFixture({ id: 'cus_001', email: 'cus_001@example.com', emailVerified: false }));
		h.customers.rows.delete('cus_002');
		h.customers.add(customerFixture({ id: 'cus_003', email: 'cus_003@example.com', phone: null }));
		const guest = emptyOfferRecord({ guestEmail: 'guest@example.com' }, 'mg_1', now);
		guest.email = { state: 'on', since: now, address: 'guest@example.com', eventId: 'e' };
		const taken = emptyOfferRecord({ guestEmail: 'cus_004@example.com' }, 'mg_2', now);
		taken.email = { state: 'on', since: now, address: 'cus_004@example.com', eventId: 'e' };
		const broken = emptyOfferRecord({ guestEmail: 'x@example.com' }, 'mg_3', now);
		broken.email = { state: 'on', since: now, address: 'other@example.com', eventId: 'e' };
		for (const row of [guest, taken, broken]) h.store.records.set(row.id, row);

		const seen: string[] = [];
		for await (const person of h.service.recipients('email')) seen.push(person.destination);
		expect(seen).toHaveLength(198 + 1);
		expect(seen).not.toContain('cus_000@example.com');
		expect(seen).not.toContain('cus_001@example.com');
		expect(seen).toContain('guest@example.com');
		expect(seen.filter((to) => to === 'cus_004@example.com')).toHaveLength(1);

		const sms: string[] = [];
		for await (const person of h.service.recipients('sms')) sms.push(person.destination);
		expect(sms).toEqual([]);
		// SMS to an account with no email on it.
		h.customers.add(customerFixture({ id: 'cus_sms', email: null }));
		const texts = emptyOfferRecord({ customerId: 'cus_sms' }, 'mt_1', now);
		texts.sms = { state: 'on', since: now, address: '+919876543210', eventId: 'e' };
		h.store.records.set(texts.id, texts);
		for await (const person of h.service.recipients('sms')) sms.push(person.destination);
		expect(sms).toEqual(['+919876543210']);
	});
});
