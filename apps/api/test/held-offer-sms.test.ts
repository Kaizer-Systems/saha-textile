import { Test } from '@nestjs/testing';
import { HeldOfferSms, type MarketingConsent, ShopEvent } from '@saha-textile/contracts';
import {
	type HeldOfferSmsEnd,
	type HeldOfferSmsRepository,
	type NewHeldOfferSms,
	type NotificationMessage,
	type NotificationResult,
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

/** India time, as the shop sees it: 22:00 on 23 Dec 2026 is 16:30 UTC. */
const IST = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:30`);
const PUBLISHED_LATE = IST('2026-12-23', '22:00');
const NEXT_MORNING = IST('2026-12-24', '09:00');

/** Held rows in memory: one per key, each taken by one caller at a time, a stale `sending` row taken over. */
class MemoryHeld implements HeldOfferSmsRepository {
	readonly rows = new Map<string, HeldOfferSms & { claimedAt: number | null }>();
	readonly holds: number[] = [];
	constructor(private readonly clock: () => number = Date.now) {}

	async hold(rows: readonly NewHeldOfferSms[]): Promise<number> {
		this.holds.push(rows.length);
		let added = 0;
		for (const row of rows) {
			if ([...this.rows.values()].some((one) => one.idempotencyKey === row.idempotencyKey)) continue;
			this.rows.set(row.id, { ...HeldOfferSms.parse({ ...row, status: 'held' }), claimedAt: null });
			added += 1;
		}
		return added;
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

/** One customer with SMS offers on for a proven Indian mobile (and email offers on). */
function customerWithOffers(h: ReturnType<typeof consentHarness>, n: number, locale: string | null = null) {
	const id = `cus_${n}`;
	const phone = `+9198765${String(43210 + n).padStart(5, '0')}`;
	h.customers.add(customerFixture({ id, email: `${id}@example.com`, phone, preferredLocale: locale } as never));
	const record = emptyOfferRecord({ customerId: id }, `mc_${n}`, '2026-12-01T00:00:00.000Z');
	record.email = { state: 'on', since: record.createdAt, address: `${id}@example.com`, eventId: 'e' };
	record.sms = { state: 'on', since: record.createdAt, address: phone, eventId: 'e' };
	h.store.records.set(record.id, record);
	return { id, phone, record };
}

function harness(people = 1) {
	const consents = consentHarness();
	const persons = Array.from({ length: people }, (_, n) => customerWithOffers(consents, n + 1, n ? null : 'bn'));
	const notifications = sender();
	const held = new MemoryHeld();
	const events = new Map<string, ShopEvent>([['evt_1', sale()]]);
	const eventRepo = { findById: vi.fn(async (id: string) => events.get(id) ?? null) };
	const config = { media: { shopOrigin: 'https://shop.example/' } };
	const messenger = new EventMessenger(
		LanguageStore.fixed(['en', 'bn']),
		consents.service,
		notifications as never,
		config as never,
		held,
	);
	const job = new HeldOfferSmsJob(held, eventRepo as never, consents.service, messenger);
	const run = (at: Date, signal = new AbortController().signal) => job.release(signal, () => at);
	return { consents, persons, notifications, held, events, eventRepo, messenger, job, run };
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

describe('offer SMS published outside the promotional hours', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('published at 22:00: the email goes, the SMS is held and sent once at 09:00 the next morning', async () => {
		// One email now and one SMS held: both count as reaching the person.
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(2);
		expect(h.notifications.delivered.map((one) => one.channel)).toEqual(['email']);
		expect(h.held.list()).toEqual([
			{
				id: expect.stringMatching(/^heldsms_/),
				idempotencyKey: 'event:evt_1:sms:mc_1',
				eventId: 'evt_1',
				consentRecordId: 'mc_1',
				dueAt: NEXT_MORNING.toISOString(),
				status: 'held',
				outcome: null,
				outboxEntryId: null,
				createdAt: PUBLISHED_LATE.toISOString(),
				doneAt: null,
			},
		]);

		// Through the night, and at 08:59, nothing goes.
		expect(await h.run(IST('2026-12-23', '23:30'))).toBeUndefined();
		expect(await h.run(IST('2026-12-24', '08:59'))).toBeUndefined();
		expect(h.notifications.sms()).toEqual([]);

		// 09:00: the SMS goes under the key it would have carried at Publish, with the links read now.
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

		// Later runs find nothing; Publish again (or a second copy holding it) holds nothing new.
		expect(await h.run(IST('2026-12-24', '09:01'))).toBeUndefined();
		expect(await announceAt(h, IST('2026-12-24', '21:30'))).toBe(1);
		expect(h.held.list()).toHaveLength(1);
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('published at 07:00: the SMS goes at 09:00 the same day', async () => {
		await announceAt(h, IST('2026-12-23', '07:00'));
		expect(h.held.list()[0]?.dueAt).toBe(IST('2026-12-23', '09:00').toISOString());
		expect(await h.run(IST('2026-12-23', '08:30'))).toBeUndefined();
		expect(await h.run(IST('2026-12-23', '09:00'))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('is dropped, never sent, when the person turns SMS offers off before 09:00', async () => {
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

	it('is dropped when the event ended, was cancelled, went back to draft or is gone before 09:00', async () => {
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
		expect(await again(sale({ status: 'live', endsAt: IST('2026-12-24', '08:00').toISOString() }))).toBe(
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
		const second = new HeldOfferSmsJob(h.held, h.eventRepo as never, h.consents.service, h.messenger);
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
		expect(await h.run(IST('2026-12-24', '09:06'))).toBe('Held offer SMS: sent 1');
		expect(h.notifications.send.mock.calls.filter(([one]) => one.channel === 'sms')).toHaveLength(2);
		expect(h.notifications.sms()).toHaveLength(1);
	});

	it('waits for the next opening when the job could not run before 21:00', async () => {
		await announceAt(h, PUBLISHED_LATE);
		// Due at 09:00, but the first run is at 21:00: outside the hours nothing goes, the next morning it does.
		expect(await h.run(IST('2026-12-24', '21:00'))).toBeUndefined();
		expect(h.held.list()[0]?.status).toBe('held');
		expect(await h.run(IST('2026-12-25', '09:00'))).toBe('Held offer SMS: sent 1');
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

	it('holds in rounds, and holds nothing without a place to hold them', async () => {
		h = harness(201);
		expect(await announceAt(h, PUBLISHED_LATE)).toBe(402);
		expect(h.held.holds).toEqual([200, 1]);
		// No store for held SMS (a script): the SMS is not sent and not held.
		const bare = new EventMessenger(LanguageStore.fixed(['en']), h.consents.service, sender() as never, null);
		vi.useFakeTimers({ now: PUBLISHED_LATE, toFake: ['Date'] });
		expect(await bare.announce(sale())).toBe(201);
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
		const jobA = new HeldOfferSmsJob(h.held, h.eventRepo as never, h.consents.service, h.messenger, a.jobs);
		const jobB = new HeldOfferSmsJob(h.held, h.eventRepo as never, h.consents.service, h.messenger, b.jobs);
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
		// A run that found nothing (here: outside the hours, on the real clock or not) writes no row.
		a.due('held-offer-sms');
		vi.spyOn(jobA, 'release').mockResolvedValueOnce(undefined);
		await a.jobs.poll('held-offer-sms');
		expect(a.runs.rows).toHaveLength(1);
	});

	it('runs on the real clock when not given one', async () => {
		const h = harness();
		// Nothing is held, so whatever the hour, the run finds nothing.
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
