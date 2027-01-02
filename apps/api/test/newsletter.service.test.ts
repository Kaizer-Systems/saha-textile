import { Coupon, consentWording, type PageLayout, type PageSection } from '@saha-textile/contracts';
import { SECTION_COMMON_DEFAULTS } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NewsletterService } from '../src/consent/newsletter.service';
import { CONSENT_CONFIG, consentHarness, customerFixture } from './consent-memory';
import { memoryLayouts } from './page-builder-memory';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

const meta = { ip: '1.2.3.4', userAgent: 'Browser', locale: 'en' as const, requestKey: null };
const code = async (work: Promise<unknown>) =>
	((await work.catch((error: unknown) => error)) as { response?: { issues?: Array<{ code: string }> } }).response
		?.issues?.[0]?.code;

/** Still running whenever this test does. */
const WELCOME_UNTIL = new Date(Date.now() + 90 * 86_400_000).toISOString();

const welcome = (over: Partial<Coupon> = {}) =>
	Coupon.parse({
		id: 'cpn_w',
		code: 'WELCOME5',
		title: 'Welcome',
		kind: 'percentOff',
		value: 5,
		capINR: 500,
		audience: { kind: 'firstOrder' },
		validUntil: WELCOME_UNTIL,
		newsletterWelcome: true,
		...over,
	});

const strip = (title: Record<string, string>, subtitle: Record<string, string>) =>
	({ ...SECTION_COMMON_DEFAULTS, id: 'news', type: 'newsletter', title, subtitle }) as unknown as PageSection;

/** Home as staff published it: `rev_1_home` since 20 Dec, then `rev_2_home` a minute ago; `rev_3_home` is a draft. */
async function homePages() {
	const { repo, pages, revisions } = memoryLayouts();
	const layout = { pageType: 'home', target: 'page', draftRevisionId: null, lastLiveRevisionId: null } as const;
	await repo.createLayout({ ...layout, id: 'home' } as unknown as PageLayout);
	let draft: string | null = null;
	for (const section of [
		strip({ en: 'Puja letters', bn: 'পুজোর চিঠি' }, { en: 'Offers first', bn: 'আগে অফার' }),
		strip({ en: 'New title', bn: 'নতুন শিরোনাম' }, { en: 'New line', bn: 'নতুন লাইন' }),
		strip({ en: 'A draft' }, {}),
	]) {
		const saved = await repo.saveDraft({
			layoutId: 'home',
			sections: [section],
			expectedDraftId: draft,
			by: 'adm_1',
			at: '2026-12-20T20:00:00.000Z',
		});
		draft = saved?.id ?? null;
	}
	const goLive = (revisionId: string, from: string) =>
		repo.goLive({
			pageType: 'home',
			target: 'page',
			entry: { revisionId, layoutId: 'home', from, until: null, by: 'adm_1' },
			at: from,
		});
	await goLive('rev_1_home', '2026-12-20T20:00:00.000Z');
	await goLive('rev_2_home', new Date(Date.now() - 60_000).toISOString());
	return { repo, pages, revisions, revision: vi.spyOn(repo, 'revision') };
}

async function harness(coupon: Coupon | null = welcome()) {
	const h = consentHarness();
	const layouts = await homePages();
	const coupons = { findWelcome: vi.fn(async () => coupon) };
	const notifications = { send: vi.fn(async (_message: unknown) => ({ status: 'sent' })) };
	const waiting = waitingMessagesInMemory();
	const newsletter = new NewsletterService(
		h.service,
		h.links,
		h.store,
		h.customers as never,
		coupons,
		notifications as never,
		h.transactions as never,
		CONSENT_CONFIG as never,
		layouts.repo,
		waiting.service,
	);
	const rows = () => [...h.store.events.values()];
	const confirmToken = () => {
		const calls = notifications.send.mock.calls as unknown as Array<[{ variables: { confirm_url: string } }]>;
		const url = calls.at(-1)?.[0].variables.confirm_url as string;
		return new URL(url).searchParams.get('confirm') as string;
	};
	return { ...h, newsletter, coupons, notifications, confirmToken, layouts, rows, waiting };
}

describe('the newsletter for guests (consent brief, 23 Dec 2026)', () => {
	it('answers "check your email" and sends a confirm link; nothing is on until the tap', async () => {
		const h = await harness();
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
				validUntil: WELCOME_UNTIL,
			},
			couponEnded: false,
		});
		expect((await h.store.findByGuestEmail('riya@example.com'))?.email.state).toBe('on');
		expect([...h.store.events.values()].at(-1)).toMatchObject({
			source: 'newsletter_confirm',
			wording: { key: 'newsletter_box' },
		});
		expect(h.notifications.send).toHaveBeenCalledWith(
			expect.objectContaining({ idempotencyKey: expect.stringMatching(/^newsletter_confirm:mc_/) }),
		);
		// The same request again sends once: it carries the request's key.
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, { ...meta, requestKey: 'rk' });
		expect(h.notifications.send).toHaveBeenLastCalledWith(
			expect.objectContaining({ idempotencyKey: expect.stringMatching(/^newsletter_confirm:mc_.+:rk$/) }),
		);
		// Opened again within its days: "You're already on the list", with the coupon again.
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('already');
	});

	describe('when the server stops after saving the request', () => {
		const email = 'late@example.com';
		const bengali = { ...meta, locale: 'bn' as const, requestKey: 'rk' };
		/** The request is saved, and its email waits; answers the round of another copy. */
		const left = async (again = false) => {
			const h = await harness();
			if (again) await h.newsletter.subscribe({ email }, null, meta);
			h.notifications.send.mockClear();
			const stopped = vi.spyOn(h.waiting.service, 'send').mockRejectedValueOnce(new Error('the server stopped'));
			await expect(h.newsletter.subscribe({ email }, null, bengali)).rejects.toThrow('the server stopped');
			stopped.mockRestore();
			expect([h.notifications.send.mock.calls.length, h.waiting.rows.size]).toEqual([0, 1]);
			expect(JSON.stringify([...h.waiting.rows.values()])).not.toContain(email);
			const round = () => {
				h.waiting.rows.forEach((row) => (row.heldUntil = 0));
				return h.waiting.service.round(wholeRound);
			};
			return { ...h, round };
		};

		it.each([false, true])('another copy sends the email, asked for again or not (%s)', async (again) => {
			const h = await left(again);
			expect(await h.round()).toBe('finished 1');
			expect(h.notifications.send).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					destination: email,
					idempotencyKey: expect.stringMatching(/^newsletter_confirm:mc_.+:rk$/),
					variables: expect.objectContaining({ confirm_url: expect.stringContaining('/bn/offers?confirm=') }),
				}),
			);
			expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('confirmed');
		});

		it('leaves it while another copy is sending it', async () => {
			const h = await left();
			h.notifications.send.mockResolvedValueOnce({ status: 'queued' });
			expect(await h.round()).toBeUndefined();
			expect(h.waiting.rows.size).toBe(1);
		});

		it('sends nothing once they confirmed, joined an account or the request is gone', async () => {
			for (const meanwhile of [{ email: { state: 'on' } }, { guestEmail: null, customerId: 'cus_9' }, null]) {
				const h = await left();
				const guest = await h.store.findByGuestEmail(email);
				vi.spyOn(h.store, 'findById').mockResolvedValueOnce((meanwhile && { ...guest, ...meanwhile }) as never);
				expect(await h.round()).toBe('finished 1');
				expect(h.notifications.send).not.toHaveBeenCalled();
			}
		});
	});

	it('keeps a guest confirmed who confirms while asking again', async () => {
		const h = await harness();
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		const waits = await h.store.findByGuestEmail('g@example.com');
		await h.newsletter.confirm(h.confirmToken(), meta);
		// What this request read just before they confirmed.
		vi.spyOn(h.store, 'findByGuestEmail').mockResolvedValueOnce(waits).mockResolvedValueOnce(waits);
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, meta);
		expect((await h.store.findByGuestEmail('g@example.com'))?.email.state).toBe('on');
	});

	it('asks again: a waiting guest’s wait starts over; a confirmed guest gets the link again', async () => {
		const h = await harness(null);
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
		const h = await harness();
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
		const h = await harness();
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
		const guest = await h.store.findByGuestEmail('riya@example.com');
		h.customers.add(customerFixture());
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('confirmed');
		expect(await h.store.findById(guest?.id as string)).toBeNull();
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('on');
	});

	it('reads a joined guest’s link as already on the list, and refuses an old link after a stop', async () => {
		const h = await harness();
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
		const h = await harness();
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

	it('says yes for no other email than the one asked: an account’s email changed at that very moment is refused', async () => {
		const h = await harness();
		h.customers.add(customerFixture());
		const moved = customerFixture({ email: 'new@example.com' });
		const hold = vi.spyOn(h.customers, 'hold');
		hold.mockResolvedValueOnce(moved);
		expect(await code(h.newsletter.subscribe({}, 'cus_1', meta))).toBe('offers_address_changed');
		// Typed by somebody signed out: the account's owner confirms by the link.
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
		hold.mockResolvedValueOnce(moved);
		expect(await code(h.newsletter.confirm(h.confirmToken(), meta))).toBe('newsletter_link_invalid');
		expect(h.rows()).toEqual([]);
	});

	it('turns email offers on at once when signed in: no email, no coupon', async () => {
		const h = await harness();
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

describe('the words a join saves are the ones the person saw (owner, 25 Dec 2026)', () => {
	const bn = { ...meta, locale: 'bn' as const };
	const fromStrip = { place: 'newsletter_box' as const, section: { revisionId: 'rev_1_home', sectionId: 'news' } };
	const popup = { place: 'newsletter_popup' as const };

	it.each([
		['newsletter_box', 'en', 'Join Our Newsletter\nNew arrivals and offers, straight to your inbox'],
		['newsletter_box', 'bn', 'আমাদের নিউজলেটারে যোগ দিন\nনতুন পণ্য আর অফারের খবর, সরাসরি আপনার ইনবক্সে'],
		[
			'newsletter_popup',
			'en',
			'Subscribe to our newsletter\nNew arrivals, festive collections and offers from Saha Textile, straight to your inbox.',
		],
		[
			'newsletter_popup',
			'bn',
			'আমাদের নিউজলেটার সাবস্ক্রাইব করুন\nসাহা টেক্সটাইলের নতুন পণ্য, উৎসবের কালেকশন আর অফার, সরাসরি আপনার ইনবক্সে।',
		],
	] as const)(
		'%s in %s: a guest’s two rows and a customer’s one have that place’s own words',
		async (place, locale, text) => {
			const h = await harness();
			const words = { key: place, date: '2026-12-25', locale, text };
			const named = { place, wording: { date: '2026-12-25' } };
			await h.newsletter.subscribe({ email: 'g@example.com', ...named }, null, { ...meta, locale });
			// The email app may open the link in the other language: the words stay those of the waiting row.
			await h.newsletter.confirm(h.confirmToken(), { ...meta, locale: locale === 'en' ? 'bn' : 'en' });
			expect(h.rows().map((row) => [row.action, row.wording])).toEqual([
				['waiting', words],
				['on', words],
			]);
			h.customers.add(customerFixture());
			await h.newsletter.subscribe(named, 'cus_1', { ...meta, locale });
			expect(h.rows().at(-1)).toMatchObject({ action: 'on', source: 'newsletter_box', wording: words });
		},
	);

	it('confirms in the waiting row’s words even after our own words have a newer version', async () => {
		const h = await harness();
		// A page opened before 25 Dec 2026 names the version it showed.
		await h.newsletter.subscribe({ email: 'g@example.com', wording: { date: '2026-12-23' } }, null, meta);
		await h.newsletter.confirm(h.confirmToken(), meta);
		expect(h.rows().at(-1)).toMatchObject({
			action: 'on',
			wording: { date: '2026-12-23', text: 'Join our newsletter: offers and news by email.' },
		});
	});

	it('saves what staff wrote in the box, though the page was published again a minute before', async () => {
		const h = await harness();
		await h.newsletter.subscribe({ email: 'g@example.com', ...fromStrip }, null, bn);
		await h.newsletter.confirm(h.confirmToken(), meta);
		// 20:00 UTC on 20 Dec is 21 Dec in India: the day those words started being shown.
		const words = { key: 'newsletter_box', date: '2026-12-21', locale: 'bn', text: 'পুজোর চিঠি\nআগে অফার' };
		expect(h.rows().map((row) => row.wording)).toEqual([words, words]);
		h.customers.add(customerFixture());
		await h.newsletter.subscribe(fromStrip, 'cus_1', meta);
		expect(h.rows().at(-1)?.wording).toEqual({
			...words,
			locale: 'en',
			text: 'Puja letters\nOffers first',
		});
	});

	it.each([
		['a revision that never was', 'rev_none', 'news'],
		['a draft', 'rev_3_home', 'news'],
		['another section', 'rev_1_home', 'hero'],
	])(
		'falls back to the box’s own words for %s: no sign-up lost, no browser’s text saved',
		async (_case, revisionId, sectionId) => {
			const h = await harness();
			const section = { revisionId, sectionId };
			const answer = await h.newsletter.subscribe(
				{ email: 'g@example.com', section, text: 'Made up' } as never,
				null,
				bn,
			);
			expect(answer).toEqual({ status: 'check_email' });
			expect(h.rows()[0]?.wording).toEqual(consentWording('newsletter_box', 'bn'));
		},
	);

	it('falls back when the page or its layout is gone, and never reads a page for the popup', async () => {
		const h = await harness();
		h.layouts.pages.clear();
		await h.newsletter.subscribe({ email: 'g@example.com', ...fromStrip }, null, meta);
		expect(h.rows()[0]?.wording).toEqual(consentWording('newsletter_box', 'en'));
		const orphan = h.layouts.revisions.get('rev_1_home')!;
		h.layouts.revisions.set('rev_1_home', { ...orphan, layoutId: 'gone' });
		await h.newsletter.subscribe({ email: 'o@example.com', ...fromStrip }, null, meta);
		expect(h.rows()[1]?.wording).toEqual(consentWording('newsletter_box', 'en'));
		h.layouts.revision.mockClear();
		await h.newsletter.subscribe({ email: 'p@example.com', ...fromStrip, ...popup }, null, meta);
		expect(h.layouts.revision).not.toHaveBeenCalled();
		expect(h.rows()[2]?.wording).toEqual(consentWording('newsletter_popup', 'en'));
	});

	it('carries the words in the link for an address with an account, and writes nothing before the tap', async () => {
		const h = await harness();
		h.customers.add(customerFixture());
		await h.newsletter.subscribe({ email: 'riya@example.com', ...fromStrip }, null, bn);
		expect(h.rows()).toEqual([]);
		const token = h.confirmToken();
		expect(h.links.read(token)).toMatchObject({
			subject: 'customer',
			words: { place: 'newsletter_box', locale: 'bn', date: null, section: fromStrip.section },
		});
		await h.newsletter.confirm(token, meta);
		expect(h.rows().map((row) => row.wording)).toEqual([
			{ key: 'newsletter_box', date: '2026-12-21', locale: 'bn', text: 'পুজোর চিঠি\nআগে অফার' },
		]);
	});

	it('gives an account the popup’s words, in the language of the page it was typed on', async () => {
		const h = await harness();
		h.customers.add(customerFixture());
		await h.newsletter.subscribe({ email: 'riya@example.com', ...popup }, null, bn);
		await h.newsletter.confirm(h.confirmToken(), meta);
		expect(h.rows()[0]?.wording).toEqual(consentWording('newsletter_popup', 'bn'));
	});

	it('confirms an account’s link made before links named their words, or whose page is gone since', async () => {
		const h = await harness();
		h.customers.add(customerFixture());
		const old = h.links.sign({
			kind: 'confirm',
			subject: 'customer',
			id: 'cus_1',
			fingerprint: h.links.fingerprint('riya@example.com'),
			issuedAt: Date.now(),
			couponMentioned: false,
			words: null,
		});
		expect((await h.newsletter.confirm(old, bn)).status).toBe('confirmed');
		expect(h.rows()[0]?.wording).toEqual(consentWording('newsletter_box', 'bn'));
		h.customers.add(customerFixture({ id: 'cus_2', email: 'mita@example.com' }));
		await h.newsletter.subscribe({ email: 'mita@example.com', ...fromStrip }, null, meta);
		h.layouts.revisions.clear();
		expect((await h.newsletter.confirm(h.confirmToken(), meta)).status).toBe('confirmed');
		expect(h.rows()[1]?.wording).toEqual(consentWording('newsletter_box', 'en'));
	});

	it('gives the account the guest’s words when the guest opened an account before the tap', async () => {
		const h = await harness();
		await h.newsletter.subscribe({ email: 'riya@example.com', ...popup }, null, bn);
		h.customers.add(customerFixture());
		await h.newsletter.confirm(h.confirmToken(), meta);
		const account = await h.store.findByCustomer('cus_1');
		expect(h.rows().at(-1)).toMatchObject({
			consentId: account?.id,
			action: 'on',
			wording: consentWording('newsletter_popup', 'bn'),
		});
	});

	it('writes one row for a double tap, and a second one for a guest who joins again in other words', async () => {
		const h = await harness();
		const tap = { ...meta, requestKey: 'rk-1' };
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, tap);
		await h.newsletter.subscribe({ email: 'g@example.com' }, null, tap);
		expect(h.rows()).toHaveLength(1);
		const again = { ...meta, requestKey: 'rk-2' };
		await h.newsletter.subscribe({ email: 'g@example.com', ...popup }, null, again);
		await h.newsletter.subscribe({ email: 'g@example.com', ...popup }, null, again);
		await h.newsletter.subscribe({ email: 'g@example.com', ...popup }, null, { ...bn, requestKey: 'rk-3' });
		expect(h.rows().map((row) => [row.action, row.wording?.key, row.wording?.locale])).toEqual([
			['waiting', 'newsletter_box', 'en'],
			['waiting', 'newsletter_popup', 'en'],
			['waiting', 'newsletter_popup', 'bn'],
		]);
		await h.newsletter.confirm(h.confirmToken(), meta);
		expect(h.rows().at(-1)).toMatchObject({ action: 'on', wording: consentWording('newsletter_popup', 'bn') });
		// Signed in, a double tap is one row too.
		h.customers.add(customerFixture());
		await h.newsletter.subscribe(popup, 'cus_1', tap);
		await h.newsletter.subscribe(popup, 'cus_1', tap);
		expect(h.rows()).toHaveLength(5);
	});

	it('uses the box’s own words when a waiting guest’s row is missing or has none', async () => {
		const h = await harness();
		for (const email of ['a@example.com', 'b@example.com', 'c@example.com']) {
			await h.newsletter.subscribe({ email, ...popup }, null, meta);
			const guest = (await h.store.findByGuestEmail(email))!;
			const eventId = guest.email.eventId as string;
			if (email.startsWith('a')) h.store.events.delete(eventId);
			if (email.startsWith('b'))
				h.store.records.set(guest.id, { ...guest, email: { ...guest.email, eventId: null } });
			if (email.startsWith('c')) h.store.events.set(eventId, { ...h.store.events.get(eventId)!, wording: null });
			await h.newsletter.confirm(h.confirmToken(), bn);
			expect(h.rows().at(-1)).toMatchObject({ action: 'on', wording: consentWording('newsletter_box', 'bn') });
		}
	});

	it('refuses a stopped guest’s old link for an account opened since: a stop is not the words of a yes', async () => {
		const h = await harness();
		await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
		const token = h.confirmToken();
		const guest = (await h.store.findByGuestEmail('riya@example.com'))!;
		h.store.records.set(guest.id, { ...guest, email: { ...guest.email, state: 'off' } });
		h.customers.add(customerFixture());
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		expect(await h.store.findByCustomer('cus_1')).toBeNull();
	});
});

describe('a confirm link made before the customer turned email offers off', () => {
	const MADE = Date.parse('2026-12-25T10:00:05.500Z');
	const DAY = 86_400_000;
	const SECOND = 1000;

	/** An account, its clock, and what a test needs to stop offers and look at what was written. */
	async function account() {
		vi.useFakeTimers({ now: MADE, toFake: ['Date'] });
		const h = await harness();
		h.customers.add(customerFixture());
		const at = (ms: number) => vi.setSystemTime(ms);
		const turn = (on: boolean) => h.service.setFromAccount('cus_1', { channel: 'email', on } as never, meta);
		const join = async () => {
			await h.newsletter.subscribe({ email: 'riya@example.com' }, null, meta);
			return h.confirmToken();
		};
		const saved = () => structuredClone({ records: [...h.store.records.values()], rows: h.rows() });
		return { ...h, at, turn, join, saved };
	}
	afterEach(() => vi.useRealTimers());

	it.each([
		['a day later', DAY],
		['a moment later, in the same second', 400],
		['a moment earlier, in the same second', -400],
	])('is refused after a stop %s, and nothing is written', async (_case, after) => {
		const h = await account();
		h.at(MADE - DAY);
		await h.turn(true);
		h.at(Math.min(MADE, MADE + after));
		if (after < 0) await h.turn(false);
		h.at(MADE);
		const token = await h.join();
		h.at(Math.max(MADE, MADE + after));
		if (after > 0) await h.turn(false);
		const before = h.saved();
		h.at(MADE + 2 * DAY);
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		expect(h.saved()).toEqual(before);
	});

	it('is refused after its own yes was turned off again, however often it is tapped', async () => {
		const h = await account();
		const token = await h.join();
		h.at(MADE + DAY);
		expect((await h.newsletter.confirm(token, { ...meta, requestKey: 'rk' })).status).toBe('confirmed');
		h.at(MADE + 2 * DAY);
		await h.turn(false);
		const before = h.saved();
		expect(await code(h.newsletter.confirm(token, { ...meta, requestKey: 'rk' }))).toBe('newsletter_link_invalid');
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		expect(h.saved()).toEqual(before);
	});

	it('is refused when the stop lands while the link is being confirmed', async () => {
		const h = await account();
		h.at(MADE - DAY);
		await h.turn(true);
		h.at(MADE);
		const token = await h.join();
		h.at(MADE + DAY);
		const find = h.customers.findById.bind(h.customers);
		vi.spyOn(h.customers, 'findById').mockImplementationOnce(async (id) => {
			const found = await find(id);
			await h.turn(false);
			return found;
		});
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('off');
	});

	it('is refused for a guest’s link too, once an account opened with that email turned offers off', async () => {
		const h = await account();
		h.customers.rows.clear();
		const token = await h.join();
		h.at(MADE + DAY);
		h.customers.add(customerFixture());
		await h.turn(true);
		await h.turn(false);
		const before = h.saved();
		expect(await code(h.newsletter.confirm(token, meta))).toBe('newsletter_link_invalid');
		expect(h.saved()).toEqual(before);
	});

	it('works for a customer with no record yet, and says so on a second tap', async () => {
		const h = await account();
		const token = await h.join();
		expect(h.store.records.size).toBe(0);
		h.at(MADE + DAY);
		expect((await h.newsletter.confirm(token, meta)).status).toBe('confirmed');
		const before = h.saved();
		expect((await h.newsletter.confirm(token, meta)).status).toBe('already');
		expect(h.saved()).toEqual(before);
	});

	it('works when email offers were already off before the link was made: the normal join', async () => {
		const h = await account();
		h.at(MADE - DAY);
		await h.turn(true);
		h.at(MADE - SECOND);
		await h.turn(false);
		h.at(MADE);
		const token = await h.join();
		h.at(MADE + DAY);
		expect((await h.newsletter.confirm(token, meta)).status).toBe('confirmed');
		expect((await h.store.findByCustomer('cus_1'))?.email.state).toBe('on');
	});

	it('works when only offer SMS was turned off since: that switch is its own', async () => {
		const h = await account();
		const token = await h.join();
		h.at(MADE + DAY);
		for (const on of [true, false]) await h.service.setFromAccount('cus_1', { channel: 'sms', on } as never, meta);
		expect((await h.newsletter.confirm(token, meta)).status).toBe('confirmed');
	});
});
