import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IntlTimeZoneData, LibphonenumberPhoneCountry } from '@saha-textile/adapters-geo';
import {
	type CountryTimeZones,
	HeldOfferSms,
	type MarketingConsent,
	ShopEvent,
	type SmsPlace,
} from '@saha-textile/contracts';
import {
	COUNTRY_TIME_ZONE_ADDITIONS,
	type HeldOfferSmsEnd,
	type HeldOfferSmsRepository,
	type NewHeldOfferSms,
	type NotificationMessage,
	type NotificationResult,
	PROMOTIONAL_SMS_HOURS,
	type PromotionalSmsCountRepository,
	type PromotionalSmsTake,
	SmsSendWindow,
	emptyOfferRecord,
} from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_CONFIG } from '../src/config/app-config';
import { MarketingConsentService } from '../src/consent/marketing-consent.service';
import { EventMessenger } from '../src/events/event-messenger';
import {
	HELD_OFFER_SMS_CLAIM_MS,
	HELD_OFFER_SMS_LEASE_MS,
	HELD_OFFER_SMS_SWEEP_MS,
	HeldOfferSmsJob,
} from '../src/events/held-offer-sms.job';
import { HELD_OFFER_SMS_REPOSITORY, NOTIFICATION_PORT } from '../src/infra/tokens';
import { LanguageStore } from '../src/languages/language-store';
import { clusterHarness } from './cluster-harness';
import { consentHarness, customerFixture } from './consent-memory';

/** India time, as the shop sees it: 22:00 on 24 Dec 2026 is 16:30 UTC. */
const IST = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:30`);
const PUBLISHED_LATE = IST('2026-12-24', '22:00');
/** India's hours open at 10:00 from 25 December 2026 (at 09:00 until then). */
const NEXT_MORNING = IST('2026-12-25', '10:00');
const INDIA = ['Asia/Calcutta'];

/** The zone table as start-up loads it: the tz data Node ships, and the rows added by hand. */
const ZONE_TABLE = new Map<string, string[]>([
	...new IntlTimeZoneData().countryZones().countries.map((row): [string, string[]] => [row.country, row.zones]),
	...COUNTRY_TIME_ZONE_ADDITIONS.map((row): [string, string[]] => [row.country, row.zones]),
]);
const zoneTable = {
	zonesOf: async (countries: readonly string[]) =>
		countries
			.filter((country) => ZONE_TABLE.has(country))
			.map((country): CountryTimeZones => ({
				country,
				zones: ZONE_TABLE.get(country) as string[],
				origin: 'tz',
				tzVersion: '2026b',
				source: 'test',
				refreshedAt: '2026-12-24T00:00:00.000Z',
			})),
};
/** The sending window as the API composes it, with the starting hours (or others a test gives). */
const windowWith = (hours = [...PROMOTIONAL_SMS_HOURS]) =>
	new SmsSendWindow(
		{ phones: new LibphonenumberPhoneCountry(), zones: zoneTable, holidays: { holidaysOf: async () => [] } },
		{ list: async () => hours },
	);

/** Held rows in memory: one per key, each taken by one caller at a time, a stale `sending` row taken over. */
class MemoryHeld implements HeldOfferSmsRepository {
	readonly rows = new Map<string, HeldOfferSms & { claimedAt: number | null }>();
	readonly holds: number[] = [];
	constructor(private readonly clock: () => number = Date.now) {}

	async hold(rows: readonly NewHeldOfferSms[]): Promise<number> {
		this.holds.push(rows.length);
		let added = 0;
		for (const { dropped, ...row } of rows) {
			if ([...this.rows.values()].some((one) => one.idempotencyKey === row.idempotencyKey)) continue;
			const status = dropped ? 'dropped' : 'held';
			const ended = { outcome: dropped ?? null, doneAt: dropped ? row.createdAt : null };
			this.rows.set(row.id, { ...HeldOfferSms.parse({ ...row, status, ...ended }), claimedAt: null });
			added += 1;
		}
		return added;
	}

	async defer(id: string, next: { dueAt: string } & SmsPlace): Promise<void> {
		const row = this.rows.get(id);
		if (row?.status === 'sending') Object.assign(row, next, { status: 'held', claimedAt: null });
	}

	async claimDue(now: Date, staleMs: number): Promise<HeldOfferSms | null> {
		// Let another caller run first, as two copies would; the pick and the write below happen together.
		await Promise.resolve();
		const due = [...this.rows.values()]
			.filter(
				(row) =>
					(row.status === 'held' && Date.parse(row.dueAt) <= now.getTime()) ||
					(row.status === 'sending' && (row.claimedAt as number) + staleMs < this.clock()),
			)
			.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id))[0];
		if (!due) return null;
		due.status = 'sending';
		due.claimedAt = this.clock();
		const { claimedAt: _claimedAt, ...row } = due;
		return { ...row };
	}

	async finish(id: string, end: HeldOfferSmsEnd): Promise<void> {
		const row = this.rows.get(id);
		if (row?.status === 'sending') Object.assign(row, end);
	}

	list() {
		return [...this.rows.values()].map(({ claimedAt: _claimedAt, ...row }) => row);
	}
}

/** The shared count of promotional SMS a number: one place a key, free again 24 hours after it was taken. */
class MemoryCounts implements PromotionalSmsCountRepository {
	readonly taken = new Map<string, Map<string, number>>();

	async take({
		mobile,
		key,
		limit,
		at,
	}: Parameters<PromotionalSmsCountRepository['take']>[0]): Promise<PromotionalSmsTake> {
		await Promise.resolve();
		const day = 24 * 60 * 60_000;
		const places = this.taken.get(mobile) ?? new Map<string, number>();
		for (const [one, when] of places) if (when + day <= at.getTime()) places.delete(one);
		this.taken.set(mobile, places);
		if (places.has(key)) return { taken: true };
		if (places.size >= limit)
			return { taken: false, freeAt: new Date(Math.min(...places.values()) + day).toISOString() };
		places.set(key, at.getTime());
		return { taken: true };
	}
}

/** The sender as the outbox makes it: the first send under a key goes, any later one gets that send's answer. */
function sender() {
	const answers = new Map<string, NotificationResult>();
	const delivered: NotificationMessage[] = [];
	const send = vi.fn(async (message: NotificationMessage): Promise<NotificationResult> => {
		await Promise.resolve();
		const key = message.idempotencyKey as string;
		const earlier = answers.get(key);
		if (earlier) return earlier;
		const answer: NotificationResult = {
			status: 'sent',
			providerMessageId: `msg91_${answers.size + 1}`,
			outboxEntryId: `outbox_${answers.size + 1}`,
		};
		answers.set(key, answer);
		delivered.push(message);
		return answer;
	});
	const sms = () => delivered.filter((one) => one.channel === 'sms');
	return { send, delivered, sms };
}

const sale = (patch: Partial<ShopEvent> = {}) =>
	ShopEvent.parse({
		id: 'evt_1',
		type: 'sale',
		name: 'Puja Sale',
		title: { en: 'Puja Sale' },
		message: { en: '<p>Up to 30% off</p>' },
		startsAt: IST('2026-12-24', '10:00').toISOString(),
		endsAt: IST('2026-12-27', '23:59').toISOString(),
		linkHref: '/collections/sarees',
		status: 'scheduled',
		...patch,
	});

/** One customer with SMS offers on for a proven mobile, Indian unless given (and email offers on). */
function customerWithOffers(
	h: ReturnType<typeof consentHarness>,
	n: number,
	locale: string | null = null,
	phone = `+9198765${String(43210 + n).padStart(5, '0')}`,
) {
	const id = `cus_${n}`;
	h.customers.add(customerFixture({ id, email: `${id}@example.com`, phone, preferredLocale: locale } as never));
	const record = emptyOfferRecord({ customerId: id }, `mc_${n}`, '2026-12-01T00:00:00.000Z');
	record.email = { state: 'on', since: record.createdAt, address: `${id}@example.com`, eventId: 'e' };
	record.sms = { state: 'on', since: record.createdAt, address: phone, eventId: 'e' };
	h.store.records.set(record.id, record);
	return { id, phone, record };
}

function harness(people: number | string[] = 1) {
	const consents = consentHarness();
	const phones = typeof people === 'number' ? Array.from({ length: people }, () => undefined) : people;
	const persons = phones.map((phone, n) => customerWithOffers(consents, n + 1, n ? null : 'bn', phone));
	const notifications = sender();
	const held = new MemoryHeld();
	const events = new Map<string, ShopEvent>([['evt_1', sale()]]);
	const eventRepo = { findById: vi.fn(async (id: string) => events.get(id) ?? null) };
	const config = { media: { shopOrigin: 'https://shop.example/' } };
	const window = windowWith();
	const messenger = new EventMessenger(
		LanguageStore.fixed(['en', 'bn']),
		consents.service,
		notifications as never,
		config as never,
		held,
		window,
	);
	const counts = new MemoryCounts();
	const job = new HeldOfferSmsJob(held, eventRepo as never, consents.service, messenger, window, counts);
	const run = (at: Date, signal = new AbortController().signal) => job.release(signal, () => at);
	return { consents, persons, notifications, held, events, eventRepo, messenger, window, counts, job, run };
}

/** Publish's message at a given moment (the clock the messenger reads). */
async function announceAt(h: ReturnType<typeof harness>, at: Date, event = sale()) {
	vi.useFakeTimers({ now: at, toFake: ['Date'] });
	try {
		return await h.messenger.announce(event);
	} finally {
		vi.useRealTimers();
	}
}

describe('offer SMS of an Indian mobile, by India’s hours', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('published at 22:00: the email goes, the SMS is batched and sent once at 10:00 the next morning', async () => {
		// One email now and one SMS batched: both count as reaching the person.
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(2);
		expect(h.notifications.delivered.map((one) => one.channel)).toEqual(['email']);
		expect(h.held.list()).toEqual([
			{
				id: expect.stringMatching(/^heldsms_/),
				idempotencyKey: 'event:evt_1:sms:mc_1',
				eventId: 'evt_1',
				consentRecordId: 'mc_1',
				dueAt: NEXT_MORNING.toISOString(),
				country: 'IN',
				timeZones: INDIA,
				status: 'held',
				outcome: null,
				outboxEntryId: null,
				createdAt: PUBLISHED_LATE.toISOString(),
				doneAt: null,
			},
		]);

		// Through the night, and at 09:59, nothing goes: India's hours open at 10:00 from this day.
		expect(await h.run(IST('2026-12-24', '23:30'))).toBeUndefined();
		expect(await h.run(IST('2026-12-25', '09:00'))).toBeUndefined();
		expect(await h.run(IST('2026-12-25', '09:59'))).toBeUndefined();
		expect(h.notifications.sms()).toEqual([]);

		// 10:00: the SMS goes under the key it would have carried at Publish, with the links read now.
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms()).toEqual([
			{
				channel: 'sms',
				category: 'marketing',
				templateKey: 'sale_announcement',
				destination: h.persons[0]?.phone,
				userId: 'cus_1',
				variables: {
					link: 'https://shop.example/bn/collections/sarees',
					stop_url: expect.stringMatching(/^https:\/\/shop\.example\/bn\/offers\?stop=/),
				},
				idempotencyKey: 'event:evt_1:sms:mc_1',
			},
		]);
		expect(h.held.list()[0]).toMatchObject({
			status: 'sent',
			outcome: 'sent',
			outboxEntryId: 'outbox_2',
			doneAt: NEXT_MORNING.toISOString(),
		});

		// Later runs find nothing; Publish again (or a second copy batching it) batches nothing new.
		expect(await h.run(IST('2026-12-25', '10:01'))).toBeUndefined();
		expect(await announceAt(h, IST('2026-12-25', '21:30'))).toBe(1);
		expect(h.held.list()).toHaveLength(1);
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('published at 07:00 before 25 December: the SMS goes at 09:00 the same day, by the hours of that day', async () => {
		await announceAt(h, IST('2026-12-23', '07:00'));
		expect(h.held.list()[0]?.dueAt).toBe(IST('2026-12-23', '09:00').toISOString());
		expect(await h.run(IST('2026-12-23', '08:30'))).toBeUndefined();
		expect(await h.run(IST('2026-12-23', '09:00'))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('published at noon: the SMS is due at once and goes at the next run, within the minute', async () => {
		const noon = IST('2026-12-24', '12:00');
		await announceAt(h, noon);
		expect(h.held.list()[0]).toMatchObject({ dueAt: noon.toISOString(), status: 'held', country: 'IN' });
		expect(await h.run(new Date(noon.getTime() + 30_000))).toBe('Held offer SMS: sent 1');
	});

	it('is dropped, never sent, when the person turns SMS offers off before the hours open', async () => {
		await announceAt(h, PUBLISHED_LATE);
		await h.consents.service.setFromAccount('cus_1', { channel: 'sms', on: false }, { locale: 'en' });
		expect((await h.consents.store.findById('mc_1'))?.sms.state).toBe('off');
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: dropped no_consent 1');
		expect(h.notifications.sms()).toEqual([]);
		expect(h.held.list()[0]).toMatchObject({ status: 'dropped', outcome: 'no_consent', outboxEntryId: null });
	});

	it('is dropped when the mobile changed, the account is blocked or the record is gone', async () => {
		h = harness(3);
		await announceAt(h, PUBLISHED_LATE);
		expect(h.held.list()).toHaveLength(3);
		h.consents.customers.add(customerFixture({ id: 'cus_1', phone: '+919800000001' }));
		h.consents.customers.add(customerFixture({ id: 'cus_2', phone: h.persons[1]?.phone, status: 'disabled' }));
		h.consents.store.records.delete('mc_3');
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: dropped no_consent 3');
		expect(h.notifications.sms()).toEqual([]);
	});

	it('is dropped when the event ended, was cancelled, went back to draft or is gone before the hours open', async () => {
		h = harness(1);
		await announceAt(h, PUBLISHED_LATE);
		const row = h.held.list()[0] as HeldOfferSms;
		const again = async (event: ShopEvent | null) => {
			if (event) h.events.set('evt_1', event);
			else h.events.delete('evt_1');
			h.held.rows.set(row.id, { ...row, status: 'held', outcome: null, doneAt: null, claimedAt: null });
			return h.run(NEXT_MORNING);
		};
		// An overnight flash sale that ended at 08:00, before the clock marked it.
		expect(await again(sale({ status: 'live', endsAt: IST('2026-12-25', '08:00').toISOString() }))).toBe(
			'Held offer SMS: dropped event_ended 1',
		);
		expect(await again(sale({ status: 'ended' }))).toBe('Held offer SMS: dropped event_ended 1');
		expect(await again(sale({ status: 'cancelled' }))).toBe('Held offer SMS: dropped event_ended 1');
		expect(await again(sale({ status: 'draft' }))).toBe('Held offer SMS: dropped event_not_published 1');
		expect(await again(null)).toBe('Held offer SMS: dropped event_not_published 1');
		expect(h.notifications.sms()).toEqual([]);
		// Still published and running: it goes.
		expect(await again(sale({ status: 'live' }))).toBe('Held offer SMS: sent 1');
	});

	it('two copies of the job send each held SMS once', async () => {
		h = harness(3);
		await announceAt(h, PUBLISHED_LATE);
		const second = new HeldOfferSmsJob(
			h.held,
			h.eventRepo as never,
			h.consents.service,
			h.messenger,
			h.window,
			h.counts,
		);
		const at = () => NEXT_MORNING;
		const said = await Promise.all([
			h.job.release(new AbortController().signal, at),
			second.release(new AbortController().signal, at),
		]);
		const total = said
			.map((line) => Number(/sent (\d+)/.exec(line ?? '')?.[1] ?? 0))
			.reduce((sum, count) => sum + count, 0);
		expect(total).toBe(3);
		expect(h.notifications.send.mock.calls.filter(([one]) => one.channel === 'sms')).toHaveLength(3);
		expect(new Set(h.notifications.sms().map((one) => one.destination)).size).toBe(3);
	});

	it('takes over a row a stopped copy left sending, and the key keeps it to one SMS', async () => {
		await announceAt(h, PUBLISHED_LATE);
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: sent 1');
		// As if the copy stopped after the send but before it ended the row.
		const row = h.held.rows.get(h.held.list()[0]?.id as string);
		Object.assign(row as object, { status: 'sending', claimedAt: Date.now() - HELD_OFFER_SMS_CLAIM_MS - 1 });
		expect(await h.run(IST('2026-12-25', '10:06'))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.send.mock.calls.filter(([one]) => one.channel === 'sms')).toHaveLength(2);
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('waits for the next opening when the job could not run before 21:00, never trying it outside', async () => {
		await announceAt(h, PUBLISHED_LATE);
		// Due at 10:00, but the first run is at 21:00: the window is shut, so the row waits for the next morning.
		expect(await h.run(IST('2026-12-25', '21:00'))).toBe('Held offer SMS: waiting for its window 1');
		expect(h.notifications.sms()).toEqual([]);
		expect(h.held.list()[0]).toMatchObject({
			status: 'held',
			dueAt: IST('2026-12-26', '10:00').toISOString(),
			country: 'IN',
			timeZones: INDIA,
		});
		expect(await h.run(IST('2026-12-26', '10:00'))).toBe('Held offer SMS: sent 1');
	});

	it('drops a row whose sale ends before the next opening, and one no hours open for any more', async () => {
		h = harness(2);
		await announceAt(h, PUBLISHED_LATE);
		h.events.set('evt_1', sale({ status: 'live', endsAt: IST('2026-12-26', '08:00').toISOString() }));
		// A run at 21:00 on the 25th: the next opening (10:00 on the 26th) is after the sale ends.
		expect(await h.run(IST('2026-12-25', '21:00'))).toBe('Held offer SMS: dropped event_ended 2');
		const noHours = new HeldOfferSmsJob(
			h.held,
			h.eventRepo as never,
			h.consents.service,
			h.messenger,
			windowWith([]),
			h.counts,
		);
		h.events.set('evt_1', sale({ status: 'live' }));
		for (const row of h.held.rows.values()) Object.assign(row, { status: 'held', outcome: null, doneAt: null });
		expect(await noHours.release(new AbortController().signal, () => NEXT_MORNING)).toBe(
			'Held offer SMS: dropped no_promotional_hours 2',
		);
	});

	it('leaves a row whose send failed to be taken over, and stops when told to', async () => {
		h = harness(2);
		await announceAt(h, PUBLISHED_LATE);
		h.notifications.send.mockRejectedValueOnce(new Error('outbox down')).mockRejectedValueOnce('down');
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: left to retry 2');
		expect(h.held.list().map((one) => one.status)).toEqual(['sending', 'sending']);
		const stop = new AbortController();
		stop.abort();
		expect(await h.run(NEXT_MORNING, stop.signal)).toBeUndefined();
	});

	it('batches in rounds, and batches nothing without a place to keep them or a window to read', async () => {
		h = harness(201);
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(402);
		expect(h.held.holds).toEqual([200, 1, 0]);
		// No store for batched SMS, or no window (a script): the SMS is not sent and not batched.
		const bare = new EventMessenger(LanguageStore.fixed(['en']), h.consents.service, sender() as never, null);
		const noWindow = new EventMessenger(
			LanguageStore.fixed(['en']),
			h.consents.service,
			sender() as never,
			null,
			h.held,
		);
		vi.useFakeTimers({ now: PUBLISHED_LATE, toFake: ['Date'] });
		expect(await bare.announce(sale())).toBe(201);
		expect(await noWindow.announce(sale())).toBe(201);
	});

	it('cannot send without a sender or the consent records', async () => {
		const person = {
			record: h.persons[0]?.record as MarketingConsent,
			destination: '+919876543211',
			customer: null,
		};
		const noSender = new EventMessenger(LanguageStore.fixed(['en']), h.consents.service, null, null, h.held);
		await expect(noSender.sendSms(sale(), person)).rejects.toThrow('no sender');
		const noRecords = new EventMessenger(LanguageStore.fixed(['en']), null, sender() as never, null, h.held);
		await expect(noRecords.sendSms(sale(), person)).rejects.toThrow('no sender');
	});
});

describe('offer SMS abroad, each by its own country’s hours', () => {
	afterEach(() => {
		vi.useRealTimers();
	});
	const NEW_YORK = '+12125550123';
	const LONDON = '+447400123456';
	const KOLKATA = '+919876543210';

	it('a sale published at 22:00 India time on Thursday goes to the UK at once, the USA at 14:00 New York time, India at 10:00', async () => {
		const h = harness([KOLKATA, LONDON, NEW_YORK]);
		// Three emails now and three SMS batched.
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(6);
		const due = Object.fromEntries(h.held.list().map((row) => [row.country, row.dueAt]));
		expect(due).toEqual({
			// 16:30 in London: inside 09:00–21:00 there, so at once.
			GB: PUBLISHED_LATE.toISOString(),
			// 09:00 in Hawaii, the last of the USA's zones to reach 09:00, is 14:00 in New York (19:00 UTC); the USA's own
			// hours (Monday to Saturday, 09:00–19:00) close at 19:00 New York time.
			US: '2026-12-24T19:00:00.000Z',
			// 10:00 India time the next morning.
			IN: NEXT_MORNING.toISOString(),
		});
		expect(h.held.list().find((row) => row.country === 'US')?.timeZones).toEqual(
			expect.arrayContaining(['America/New_York', 'America/Los_Angeles', 'Pacific/Honolulu']),
		);
		// Each batch goes when its own window opens, and nobody is tried before.
		expect(await h.run(PUBLISHED_LATE)).toBe('Held offer SMS: sent 1');
		expect(await h.run(new Date('2026-12-24T18:59:00.000Z'))).toBeUndefined();
		expect(await h.run(new Date('2026-12-24T19:00:00.000Z'))).toBe('Held offer SMS: sent 1');
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms().map((one) => one.destination)).toEqual([LONDON, NEW_YORK, KOLKATA]);
	});

	it('drops at once a number with no known zone, and a person whose window opens after the sale ends', async () => {
		const h = harness([KOLKATA, LONDON, '+80012345678']);
		const ending = sale({ endsAt: IST('2026-12-25', '08:00').toISOString() });
		h.events.set('evt_1', ending);
		// Only London's window opens before the sale ends: one email each and one SMS.
		expect(await announceAt(h, PUBLISHED_LATE, ending)).toBe(4);
		// The rows waiting are written first, then the rows dropped.
		expect(h.held.list().map((row) => [row.country, row.status, row.outcome])).toEqual([
			['GB', 'held', null],
			['IN', 'dropped', 'event_ended'],
			[null, 'dropped', 'no_time_zone'],
		]);
		expect(await h.run(PUBLISHED_LATE)).toBe('Held offer SMS: sent 1');
		expect(await h.run(NEXT_MORNING)).toBeUndefined();
	});

	it('skips the days a country’s own hours allow nothing, says so, and keeps going past a failed email', async () => {
		const h = harness([KOLKATA]);
		// India's hours limited to Monday–Thursday (a country's own rule, as data): Thursday 22:00 waits for Monday.
		const weekdays = PROMOTIONAL_SMS_HOURS.map((rule) =>
			rule.country === 'IN'
				? { ...rule, windows: [{ days: [1, 2, 3, 4], startMinute: 540, endMinute: 1260 }] }
				: rule,
		);
		const messenger = new EventMessenger(
			LanguageStore.fixed(['en']),
			h.consents.service,
			h.notifications as never,
			null,
			h.held,
			windowWith(weekdays),
		);
		const log = vi.spyOn(Logger.prototype, 'log');
		h.notifications.send.mockRejectedValueOnce('provider down');
		vi.useFakeTimers({ now: PUBLISHED_LATE, toFake: ['Date'] });
		// The email failed (not counted); the SMS is batched for Monday, inside a sale that runs to 10 Jan.
		expect(await messenger.announce(sale({ endsAt: IST('2027-01-10', '23:59').toISOString() }))).toBe(1);
		expect(h.held.list()[0]?.dueAt).toBe(IST('2026-12-28', '09:00').toISOString());
		expect(log).toHaveBeenCalledWith(
			`Event evt_1: 1 offer SMS for IN due ${IST('2026-12-28', '09:00').toISOString()}; no hours in all its zones on 2026-12-25, 2026-12-26, 2026-12-27`,
		);
		log.mockRestore();
	});

	it('writes the dropped rows in rounds too', async () => {
		const h = harness(Array.from({ length: 200 }, (_, n) => `+800${String(10_000_000 + n)}`));
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(200);
		expect(h.held.holds).toEqual([200, 0, 0]);
		expect(h.held.list().every((row) => row.outcome === 'no_time_zone')).toBe(true);
	});
});

describe('the daily limit of promotional SMS a number (Vietnam and Bangladesh: three)', () => {
	afterEach(() => {
		vi.useRealTimers();
	});
	const HANOI = '+84912345678';
	/** Noon in Hanoi on Friday 25 December 2026. */
	const NOON = new Date('2026-12-25T05:00:00.000Z');
	/** `count` sales announced at noon, each with its own SMS to the one number. */
	async function announced(count: number, endsAt = '2026-12-31T00:00:00.000Z') {
		const h = harness([HANOI]);
		for (let n = 1; n <= count; n += 1) {
			const event = sale({ id: `evt_${n}`, status: 'live', endsAt });
			h.events.set(event.id, event);
			await announceAt(h, NOON, event);
		}
		return h;
	}

	it('sends three in 24 hours, and the fourth when the first of them is 24 hours old', async () => {
		const h = await announced(4);
		expect(await h.run(NOON)).toBe('Held offer SMS: sent 3, waiting for the daily limit 1');
		expect(h.notifications.sms()).toHaveLength(3);
		const waiting = h.held.list().find((row) => row.status === 'held');
		expect(waiting).toMatchObject({ country: 'VN', dueAt: '2026-12-26T05:00:00.000Z', outcome: null });
		expect(await h.run(new Date('2026-12-26T04:59:00.000Z'))).toBeUndefined();
		expect(await h.run(new Date('2026-12-26T05:00:00.000Z'))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms()).toHaveLength(4);
	});

	it('is one count for every copy, and a send taken over is not counted twice', async () => {
		const h = await announced(4);
		const second = new HeldOfferSmsJob(
			h.held,
			h.eventRepo as never,
			h.consents.service,
			h.messenger,
			h.window,
			h.counts,
		);
		await Promise.all([h.run(NOON), second.release(new AbortController().signal, () => NOON)]);
		expect(h.notifications.sms()).toHaveLength(3);
		// As if a copy stopped after the third send but before it ended its row.
		const sent = h.held.list().find((row) => row.status === 'sent');
		Object.assign(h.held.rows.get(sent?.id as string) as object, {
			status: 'sending',
			claimedAt: Date.now() - HELD_OFFER_SMS_CLAIM_MS - 1,
		});
		expect(await h.run(new Date(NOON.getTime() + 60_000))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms()).toHaveLength(3);
	});

	it('drops one whose sale is over before a place is free, or whose country has no hours by then', async () => {
		const h = await announced(4, '2026-12-26T04:00:00.000Z');
		expect(await h.run(NOON)).toBe('Held offer SMS: sent 3, dropped event_ended 1');

		// Vietnam's hours and the default both end today: nothing opens any more once a place is free.
		const g = await announced(4);
		const lastDay = PROMOTIONAL_SMS_HOURS.filter((rule) => rule.country === 'VN').map((rule) => ({
			...rule,
			to: '2026-12-25',
		}));
		const job = new HeldOfferSmsJob(
			g.held,
			g.eventRepo as never,
			g.consents.service,
			g.messenger,
			windowWith([
				...lastDay,
				{ ...(lastDay[0] as (typeof lastDay)[number]), key: 'default-old', country: null, allowed: null },
			]),
			g.counts,
		);
		expect(await job.release(new AbortController().signal, () => NOON)).toBe(
			'Held offer SMS: sent 3, dropped no_promotional_hours 1',
		);
	});

	it('counts nothing where the hours in force set no limit', async () => {
		const h = harness(1);
		await announceAt(h, PUBLISHED_LATE);
		expect(await h.run(NEXT_MORNING)).toBe('Held offer SMS: sent 1');
		expect(h.counts.taken.size).toBe(0);
	});
});

describe('the consent record for one held SMS', () => {
	it('is read again by the same checks as the senders’ list', async () => {
		const h = consentHarness();
		const { phone } = customerWithOffers(h, 1);
		expect(await h.service.recipientById('mc_1', 'sms')).toMatchObject({ destination: phone });
		expect(await h.service.recipientById('mc_none', 'sms')).toBeNull();
		const guest = emptyOfferRecord({ guestEmail: 'guest@example.com' }, 'mg_1', '2026-12-01T00:00:00.000Z');
		guest.email = { state: 'on', since: guest.createdAt, address: 'guest@example.com', eventId: 'e' };
		h.store.records.set(guest.id, guest);
		expect(await h.service.recipientById('mg_1', 'email')).toMatchObject({ customer: null });
		expect(await h.service.recipientById('mg_1', 'sms')).toBeNull();
	});
});

describe('the held-offer-sms timed job', () => {
	it('runs in one copy a minute, writing a run row only when it sent or dropped something', async () => {
		const h = harness();
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		const jobA = new HeldOfferSmsJob(
			h.held,
			h.eventRepo as never,
			h.consents.service,
			h.messenger,
			h.window,
			h.counts,
			a.jobs,
		);
		const jobB = new HeldOfferSmsJob(
			h.held,
			h.eventRepo as never,
			h.consents.service,
			h.messenger,
			h.window,
			h.counts,
			b.jobs,
		);
		jobA.onModuleInit();
		jobB.onModuleInit();
		// Without the registry (a script) there is nothing to register with.
		h.job.onModuleInit();
		expect(a.jobs.registered()).toEqual(['held-offer-sms']);
		const release = vi.spyOn(jobA, 'release').mockResolvedValueOnce('Held offer SMS: sent 4');
		vi.spyOn(jobB, 'release').mockResolvedValueOnce('Held offer SMS: sent 4');
		// Both copies poll at once: one takes the lease and runs, the other does not.
		expect((await Promise.all([a.jobs.poll('held-offer-sms'), b.jobs.poll('held-offer-sms')])).sort()).toEqual([
			'not-taken',
			'ran',
		]);
		expect(a.runs.rows).toEqual([
			expect.objectContaining({ job: 'held-offer-sms', detail: 'Held offer SMS: sent 4' }),
		]);
		const lease = a.leases.rows.get('held-offer-sms');
		expect(lease?.nextRunAt?.getTime()).toBe((lease?.acquiredAt?.getTime() ?? 0) + HELD_OFFER_SMS_SWEEP_MS);
		expect(HELD_OFFER_SMS_LEASE_MS).toBe(2 * HELD_OFFER_SMS_SWEEP_MS);
		release.mockRestore();
		// A run that found nothing due writes no row.
		a.due('held-offer-sms');
		vi.spyOn(jobA, 'release').mockResolvedValueOnce(undefined);
		await a.jobs.poll('held-offer-sms');
		expect(a.runs.rows).toHaveLength(1);
	});

	it('runs on the real clock when not given one', async () => {
		const h = harness();
		// Nothing is batched, so whatever the hour, the run finds nothing.
		expect(await h.job.release(new AbortController().signal)).toBeUndefined();
	});
});

describe('EventMessenger as Nest builds it', () => {
	it('names the consent service as its injection token, so Nest passes it instead of null', async () => {
		const declared = Reflect.getMetadata('self:paramtypes', EventMessenger) as { index: number; param: unknown }[];
		expect(declared).toContainEqual({ index: 1, param: MarketingConsentService });
		const consents = {
			recipients: vi.fn(async function* (channel: string) {
				yield { record: { id: `mc_${channel}` }, destination: 'x', customer: null };
			}),
		};
		const moduleRef = await Test.createTestingModule({
			providers: [
				EventMessenger,
				{ provide: LanguageStore, useValue: LanguageStore.fixed(['en']) },
				{ provide: MarketingConsentService, useValue: consents },
				{ provide: NOTIFICATION_PORT, useValue: { send: vi.fn() } },
				{ provide: APP_CONFIG, useValue: { media: { shopOrigin: 'https://shop.example/' } } },
				{ provide: HELD_OFFER_SMS_REPOSITORY, useValue: new MemoryHeld() },
			],
		}).compile();
		// The consent records reach the messenger: each person by email and by SMS is counted.
		expect(await moduleRef.get(EventMessenger).count()).toBe(2);
		expect(consents.recipients).toHaveBeenCalledWith('sms');
	});
});
