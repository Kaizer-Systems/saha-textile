import { type BlogPost, type MailboxVacation, MediaAsset, type ShareLink } from '@saha-textile/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlogAdminService } from '../src/blog/blog-admin.service';
import { LanguageStore } from '../src/languages/language-store';
import { MailboxSettingsService } from '../src/mailboxes/mailbox-settings.service';
import { MailboxBookkeeping } from '../src/mailboxes/mailbox-support';
import { MediaSharingService } from '../src/media/media-sharing.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** 10 in the morning of 26 December 2026 in India. */
const NOW = new Date('2026-12-26T04:30:00.000Z');
const TODAY = '2026-12-26';

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('the day a blog post carries', () => {
	const setup = () => {
		const posts = new Map<string, BlogPost>();
		const nothing = {
			findManyByIds: async () => [],
			hold: async () => [],
			findById: async () => null,
			findBySource: async () => null,
		};
		const repo = {
			findById: async (id: string) => posts.get(id) ?? null,
			findBySlug: async () => null,
			save: async (post: BlogPost) => (posts.set(post.id, post), post),
		};
		const service = new BlogAdminService(
			repo as never,
			nothing as never,
			nothing as never,
			nothing as never,
			nothing as never,
			{ getUrl: (key: string) => key } as never,
			LanguageStore.fixed(['en', 'bn']),
			null,
			null,
			dateRulesOver(),
		);
		return { service, posts };
	};
	const write = (publishedAt?: string | null) =>
		({
			title: { en: 'How a Jamdani is woven' },
			excerpt: {},
			content: {},
			coverAssetId: null,
			shareImageAssetId: null,
			categoryIds: [],
			tagIds: [],
			featured: false,
			sticky: false,
			author: {},
			seoTitle: {},
			seoDescription: {},
			expectedUpdatedAt: null,
			...(publishedAt === undefined ? {} : { publishedAt }),
		}) as never;
	const NEW_YEAR = '2026-12-31T18:30:00.000Z';
	const FAR_AWAY = '2098-12-31T18:30:00.000Z';

	it('may be long ago or some months ahead, never years ahead of any plan', async () => {
		const { service } = setup();
		const sent = (day?: string | null) => refusedDay(service.create(write(day), 'adm'));
		expect(await sent()).toBe('taken');
		expect(await sent(null)).toBe('taken');
		expect(await sent('1987-05-01T18:30:00.000Z')).toBe('taken');
		expect(await sent(NEW_YEAR)).toBe('taken');
		expect(await sent(FAR_AWAY)).toMatchObject({
			code: 'date_beyond_horizon',
			sent: '2099-01-01',
			last: '2027-12-26',
		});
	});

	it('stays as it was saved, and is judged when it is changed', async () => {
		const { service, posts } = setup();
		const { post } = await service.create(write(NEW_YEAR), 'adm');
		posts.set(post.id, { ...post, publishedAt: FAR_AWAY });
		expect(await refusedDay(service.update(post.id, write(), 'adm'))).toBe('taken');
		expect(await refusedDay(service.update(post.id, write(FAR_AWAY), 'adm'))).toBe('taken');
		expect(posts.get(post.id)?.publishedAt).toBe(FAR_AWAY);
		expect(await refusedDay(service.update(post.id, write('2099-01-01T18:30:00.000Z'), 'adm'))).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'publishedAt',
		});
		expect(posts.get(post.id)?.publishedAt).toBe(FAR_AWAY);
		expect(await refusedDay(service.update(post.id, write(null), 'adm'))).toBe('taken');
		expect(posts.get(post.id)?.publishedAt).toBeNull();
	});
});

describe('the day a share link stops with', () => {
	const setup = () => {
		const links = new Map<string, ShareLink>();
		const file = MediaAsset.parse({
			id: 'med_pdf',
			kind: 'file',
			originalFormat: 'application/pdf',
			originalByteSize: 5000,
			slug: 'med-pdf',
			originalStorageKey: 'media/med_pdf/original.pdf',
			displayName: 'Bridal catalogue 2027.pdf',
			visibility: 'private',
			processing: { state: 'ready', attempts: 0, error: null, processedAt: NOW.toISOString() },
		});
		const service = new MediaSharingService(
			{
				create: async (link: ShareLink) => (links.set(link.id, link), link),
				findById: async (id: string) => links.get(id) ?? null,
				setExpiry: async (id: string, expiresAt: string | null) =>
					!!links.set(id, { ...(links.get(id) as ShareLink), expiresAt }),
			} as never,
			{ findById: async () => file } as never,
			{} as never,
			{} as never,
			{ append: async () => undefined } as never,
			{} as never,
			{ findById: async () => null },
			dateRulesOver(),
		);
		return { service, links };
	};
	const until = (expiresAt: string) => ({ expiry: 'date', expiresAt, who: 'anyone' }) as const;
	const END_OF_TODAY = '2026-12-26T18:29:59.999Z';

	it('is today or later, within the planning horizon; a length of time needs no day', async () => {
		const { service, links } = setup();
		const sent = (body: Parameters<typeof service.create>[2]) => refusedDay(service.create('adm', 'med_pdf', body));
		expect(await sent({ expiry: '7d', who: 'anyone' })).toBe('taken');
		expect(await sent({ expiry: 'never', who: 'anyone' })).toBe('taken');
		expect(await sent(until(END_OF_TODAY))).toBe('taken');
		expect([...links.values()].map((link) => link.expiresAt)).toEqual([
			'2027-01-02T04:30:00.000Z',
			null,
			END_OF_TODAY,
		]);
		expect(await sent(until('2026-12-25T18:29:59.999Z'))).toMatchObject({
			code: 'date_before_now',
			sent: '2026-12-25',
			first: TODAY,
		});
		expect(await sent(until('2099-01-01T18:29:59.999Z'))).toMatchObject({ code: 'date_beyond_horizon' });
		// A script's own moment of today that has gone by: the day is right, the link would never open.
		expect(await sent(until('2026-12-26T04:00:00.000Z'))).toMatchObject({ code: 'date_in_past' });
		expect(links.size).toBe(3);
	});

	it('is judged again when it is changed; the day it has may stay', async () => {
		const { service, links } = setup();
		const { id } = await service.create('adm', 'med_pdf', until(END_OF_TODAY));
		const far = '2099-01-01T18:29:59.999Z';
		links.set(id, { ...(links.get(id) as ShareLink), expiresAt: far });
		const change = (body: Parameters<typeof service.update>[2]) => refusedDay(service.update('adm', id, body));
		expect(await change({ expiry: 'date', expiresAt: far })).toBe('taken');
		expect(await change({ expiry: 'date', expiresAt: '2098-01-01T18:29:59.999Z' })).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'expiresAt',
		});
		expect(links.get(id)?.expiresAt).toBe(far);
		expect(await change({ expiry: 'date', expiresAt: '2027-01-31T18:29:59.999Z' })).toBe('taken');
		expect(await change({ expiry: 'never' })).toBe('taken');
		expect(links.get(id)?.expiresAt).toBeNull();
	});
});

describe('the days of a mailbox’s automatic reply', () => {
	const reply = (over: Partial<MailboxVacation> = {}): MailboxVacation => ({
		enabled: true,
		subject: 'Closed for Puja',
		message: 'We reply after the holidays.',
		contactsOnly: false,
		domainOnly: false,
		startTime: null,
		endTime: null,
		...over,
	});
	const setup = (current: MailboxVacation) => {
		const gmail = {
			getVacation: vi.fn(async () => current),
			updateVacation: vi.fn(async (_with: unknown, next: MailboxVacation) => next),
			featuresMissing: () => [],
		};
		const box = { id: 'care', address: 'care@shop.test', status: 'connected', grantedScopes: [], sendAs: [] };
		const service = new MailboxSettingsService(
			gmail as never,
			{ findById: async () => box, save: async (row: unknown) => row } as never,
			{
				listForAdminUser: async () => [{ mailboxId: 'care', adminUserId: 'boss', rights: ['settings'] }],
			} as never,
			{ get: async () => 'refresh-token' } as never,
			new MailboxBookkeeping(
				{ save: async (row: unknown) => row } as never,
				{ append: async () => undefined } as never,
				{ findById: async () => null } as never,
			),
			dateRulesOver(),
		);
		return { gmail, save: (write: MailboxVacation) => refusedDay(service.saveVacation('boss', 'care', write)) };
	};
	/** Whole days in India: from the first moment of one, to the moment the other is over. */
	const days = (from: string | null, until: string | null) => ({
		startTime: from && new Date(`${from}T00:00:00+05:30`).toISOString(),
		endTime: until && new Date(Date.parse(`${until}T00:00:00+05:30`) + 86_400_000).toISOString(),
	});

	it('it may have begun before today; its last day is today or later and not before the first', async () => {
		const { gmail, save } = setup(reply({ enabled: false }));
		expect(await save(reply())).toBe('taken');
		expect(await save(reply(days('2026-12-21', TODAY)))).toBe('taken');
		expect(await save(reply(days('2026-12-28', '2026-12-28')))).toBe('taken');
		expect(gmail.updateVacation).toHaveBeenCalledTimes(3);
		expect(await save(reply(days(null, '2026-12-25')))).toMatchObject({
			code: 'date_before_now',
			path: 'endTime',
			sent: '2026-12-25',
			first: TODAY,
		});
		expect(await save(reply(days('2026-12-30', '2026-12-28')))).toMatchObject({
			code: 'date_before_start',
			path: 'endTime',
			sent: '2026-12-28',
		});
		expect(await save(reply(days('2098-12-31', null)))).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'startTime',
		});
		expect(gmail.updateVacation).toHaveBeenCalledTimes(3);
	});

	it('one that is on keeps its days, also after the last of them; switched on again it needs days ahead', async () => {
		const over = days('2026-12-01', '2026-12-20');
		expect(await setup(reply(over)).save(reply({ ...over, message: 'We are back.' }))).toBe('taken');
		expect(await setup(reply({ ...over, enabled: false })).save(reply(over))).toMatchObject({
			code: 'date_before_now',
			sent: '2026-12-20',
		});
	});

	it('one that is off holds any days, and Gmail isn’t asked for the reply before it', async () => {
		const { gmail, save } = setup(reply());
		expect(await save(reply({ enabled: false, ...days('2026-12-01', '2026-12-20') }))).toBe('taken');
		expect(gmail.getVacation).not.toHaveBeenCalled();
	});
});
