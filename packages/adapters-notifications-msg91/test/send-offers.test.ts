import type { MarketingConsent, NotificationTemplate } from '@saha-textile/contracts';
import type {
	MessageOutboxRepository,
	NotificationMessage,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Msg91NotificationAdapter } from '../src/msg91-notification.adapter.js';
import { claimsFrom, planFrom } from './plan-and-claims.js';

/**
 * Offers go by the person's own consent record (consent brief, approved 23 Dec 2026): a customer's by their id, a
 * guest's by the email; an offer SMS to a mobile of any country, only inside its country's sending window (owner,
 * 24 Dec 2026); never a marketing WhatsApp message (there is no switch for it).
 */
const record = (over: Partial<MarketingConsent>): MarketingConsent => ({
	id: 'mc_1',
	customerId: 'cus_1',
	guestEmail: null,
	email: { state: 'off', since: null, address: null, eventId: null },
	sms: { state: 'off', since: null, address: null, eventId: null },
	expireAt: null,
	createdAt: '2026-12-23T00:00:00.000Z',
	updatedAt: '2026-12-23T00:00:00.000Z',
	...over,
});

/** The window as core works it out: here, open for an Indian mobile from 09:00 to 21:00 India time, and for a UK one by day. */
const indiaAndUk = {
	openFor: vi.fn(async (mobile: string, at: Date) => {
		const hour = mobile.startsWith('+91')
			? (at.getUTCHours() * 60 + at.getUTCMinutes() + 330) / 60
			: at.getUTCHours();
		return hour >= 9 && hour < 21;
	}),
};

const build = (
	records: { byCustomer?: MarketingConsent | null; byGuest?: MarketingConsent | null },
	now: string,
	smsWindow: typeof indiaAndUk | null = indiaAndUk,
) => {
	const appended: Record<string, unknown>[] = [];
	const updates: Record<string, unknown>[] = [];
	const outbox = {
		append: vi.fn(async (entry: Record<string, unknown>) => entry),
		claimSend: claimsFrom(() => null, appended),
		updateStatus: vi.fn(async (input: Record<string, unknown>) => void updates.push(input)),
	} as unknown as MessageOutboxRepository;
	const settings = {
		findSettings: vi.fn(async () => null),
		...planFrom(() => null),
	} as unknown as NotificationSettingsRepository;
	const templates = {
		findByKey: vi.fn(
			async (key: string, channel: string) =>
				({
					key,
					channel,
					status: 'approved',
					emailTemplateId: 'saha_textile_email_newsletter_issue',
					msg91SmsTemplateId: 'msg91_sale',
					whatsappTemplateId: 'wa_sale',
				}) as unknown as NotificationTemplate,
		),
	} as unknown as NotificationTemplateRepository;
	const offers = {
		findByCustomer: vi.fn(async () => records.byCustomer ?? null),
		findByGuestEmail: vi.fn(async () => records.byGuest ?? null),
	};
	const fetchImpl = vi.fn(async () => new Response('{"request_id":"r1"}', { status: 200 }));
	const adapter = new Msg91NotificationAdapter({
		config: { authKey: 'k', emailFromFor: () => 'newsletter@sahatextile.com', senderId: 'SAHAT' },
		settings,
		templates,
		outbox,
		offers,
		fetchImpl,
		now: () => new Date(now),
		...(smsWindow ? { smsWindow } : {}),
	});
	return { adapter, offers, updates, fetchImpl };
};

const offer = (over: Partial<NotificationMessage>): NotificationMessage => ({
	channel: 'email',
	category: 'marketing',
	templateKey: 'newsletter_issue',
	destination: 'riya@example.com',
	...over,
});

const DAY = '2026-12-23T06:00:00.000Z'; // 11:30 India time
const NIGHT = '2026-12-23T17:00:00.000Z'; // 22:30 India time

describe('offers go by the consent record', () => {
	it("sends a guest's newsletter to the confirmed address only", async () => {
		const guest = record({
			customerId: null,
			guestEmail: 'riya@example.com',
			email: { state: 'on', since: DAY, address: 'riya@example.com', eventId: 'e1' },
		});
		const on = build({ byGuest: guest }, DAY);
		expect((await on.adapter.send(offer({}))).status).toBe('sent');
		expect(on.offers.findByGuestEmail).toHaveBeenCalledWith('riya@example.com');
		const other = build({ byGuest: guest }, DAY);
		expect((await other.adapter.send(offer({ destination: 'someone@example.com' }))).status).toBe(
			'suppressed_no_consent',
		);
	});

	it('sends an offer SMS to a mobile of any country with SMS offers on, only inside its country’s window', async () => {
		const customer = record({ sms: { state: 'on', since: DAY, address: '+919876543210', eventId: 'e2' } });
		const sms = offer({
			channel: 'sms',
			templateKey: 'sale_announcement',
			destination: '+919876543210',
			userId: 'cus_1',
		});
		const day = build({ byCustomer: customer }, DAY);
		expect((await day.adapter.send(sms)).status).toBe('sent');
		expect(indiaAndUk.openFor).toHaveBeenCalledWith('+919876543210', new Date(DAY));
		const night = build({ byCustomer: customer }, NIGHT);
		expect((await night.adapter.send(sms)).status).toBe('suppressed_no_consent');
		expect(night.updates[0]).toMatchObject({ errorMessage: 'Outside promotional SMS hours' });
		expect(night.fetchImpl).not.toHaveBeenCalled();
		// 17:00 in London is inside the UK's window, though it is 22:30 in India: the UK number goes.
		const abroad = build(
			{ byCustomer: record({ sms: { state: 'on', since: DAY, address: '+447400123456', eventId: 'e3' } }) },
			NIGHT,
		);
		expect((await abroad.adapter.send({ ...sms, destination: '+447400123456' })).status).toBe('sent');
		// With no window to read, no offer SMS goes.
		const noWindow = build({ byCustomer: customer }, DAY, null);
		expect((await noWindow.adapter.send(sms)).status).toBe('suppressed_no_consent');
		expect(noWindow.fetchImpl).not.toHaveBeenCalled();
	});

	it('never sends a marketing WhatsApp message', async () => {
		const { adapter, offers } = build({ byCustomer: record({}) }, DAY);
		expect(
			(await adapter.send(offer({ channel: 'whatsapp', destination: '+919876543210', userId: 'cus_1' }))).status,
		).toBe('suppressed_no_consent');
		expect(offers.findByCustomer).not.toHaveBeenCalled();
	});
});
