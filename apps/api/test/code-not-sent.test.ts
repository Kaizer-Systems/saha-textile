import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { Msg91NotificationAdapter } from '@saha-textile/adapters-notifications-msg91';
import type { NotificationTemplate } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../src/auth/auth.service';
import { SignupService } from '../src/auth/signup.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { SetupChecksService } from '../src/payroll/setup-checks';
import { pendingMessagesInMemory } from './pending-messages-copy';

/**
 * "Code sent" is never shown for a code that did not go, through the real MSG91 adapter: a template with no MSG91 id
 * yet (an SMS still waiting for DLT), and MSG91 refusing the message. What the page says is the same for an address
 * with an account and one without.
 */
const template = (key: string, channel: 'email' | 'sms', id: string | null): NotificationTemplate =>
	({
		id: `nt_${key}_${channel}`,
		key,
		channel,
		category: 'transactional',
		name: key,
		status: id ? 'approved' : 'pending_approval',
		dltHeaderId: null,
		dltTemplateId: null,
		msg91SmsTemplateId: channel === 'sms' ? id : null,
		emailTemplateId: channel === 'email' ? id : null,
		whatsappTemplateId: null,
	}) as unknown as NotificationTemplate;

/** The shop's sign-in and sign-up on MSG91, with the templates given and what MSG91 answers. */
function shop(templates: NotificationTemplate[], msg91: { status: number; body: unknown } = { status: 200, body: {} }) {
	const asked = vi.fn(async () => Response.json(msg91.body, { status: msg91.status }));
	const notifications = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test', emailDomain: 'example.test' },
		settings: {
			findSettings: async () => null,
			incrementUsage: async () => {},
			reserveUsage: async () => true,
			releaseUsage: async () => {},
		} as never,
		templates: {
			findByKey: async (key: string, channel: string) =>
				templates.find((row) => row.key === key && row.channel === channel) ?? null,
		} as never,
		outbox: {
			append: async () => {},
			updateStatus: async () => {},
			claimSend: async (entry: unknown) => ({ claimed: entry }),
		} as never,
		offers: {} as never,
		fetchImpl: asked as never,
	});
	const lookedUp = vi.fn(async (identifier: string) =>
		identifier === 'known@example.test' ? { id: 'cus_1', status: 'active', email: identifier } : null,
	);
	const counts = { taken: 0 };
	const auth = new AuthService(
		{
			jwt: { refreshSecret: 'refresh-pepper' },
			cookies: { csrfSecret: 'pepper' },
			otp: { ttlSeconds: 600, maxAttempts: 5 },
			auth: {},
			media: { shopOrigin: 'https://shop.test' },
		} as never,
		{} as never,
		{ findAuthStateByIdentifier: lookedUp } as never,
		{} as never,
		{} as never,
		{} as never,
		{ upsertActive: async () => {}, findActive: async () => null } as never,
		{ create: async () => {} } as never,
		{} as never,
		{
			take: async () => ({ allowed: true, count: ++counts.taken }),
			giveBack: async () => void counts.taken--,
		} as never,
		notifications,
		pendingMessagesInMemory().repository,
		{} as never,
		{} as never,
		new LibphonenumberPhoneCodes(),
	);
	const none = {} as never;
	const controller = new StorefrontAuthController(auth, none, none, none, none, none, none, none);
	return { auth, asked, controller, counts, lookedUp };
}

const signUp = (auth: AuthService) => {
	const field = { value: null, sends: 0, lastSentAt: null };
	const record = {
		id: 'psu_1',
		sessionKey: 's',
		absoluteExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
		email: { ...field, value: 'new@example.test' },
		phone: { ...field, value: '+919830012345' },
	};
	const returned = vi.fn(async () => {});
	const service = new SignupService(
		{} as never,
		{ claimSend: async () => record, returnSend: returned } as never,
		{} as never,
		{} as never,
		auth,
		{ refuseMobile: async () => undefined },
	);
	return { send: (by: 'email' | 'phone') => service.requestOtp(record as never, by, '203.0.113.9'), returned };
};

const refusalOf = (work: Promise<unknown>) =>
	work.then(
		(answer) => ({ answer }),
		(error: { code?: string; response?: { issues: { code: string }[] } }) => ({
			refused: error.code ?? error.response?.issues[0]?.code,
		}),
	);

describe('a code that did not go is never called sent', () => {
	it('says so in sign-up when the SMS template has no MSG91 id, and counts nothing', async () => {
		const { auth, asked, counts } = shop([template('otp_register', 'sms', null)]);
		const { send, returned } = signUp(auth);
		await expect(refusalOf(send('phone'))).resolves.toEqual({ refused: 'otp_not_sent' });
		expect(asked).not.toHaveBeenCalled();
		expect(returned).toHaveBeenCalledTimes(1);
		expect(counts.taken).toBe(0);
	});

	it('says so when MSG91 refuses it, and keeps what was counted: the message may have cost', async () => {
		const { auth, asked, counts } = shop([template('otp_register', 'email', 'tpl')], {
			status: 402,
			body: { message: 'no credit' },
		});
		const { send, returned } = signUp(auth);
		await expect(refusalOf(send('email'))).resolves.toEqual({ refused: 'otp_not_sent' });
		expect(asked).toHaveBeenCalledTimes(1);
		expect(returned).toHaveBeenCalledTimes(1);
		expect(counts.taken).toBe(3);
	});

	it('answers a sign-in code alike for every address: refused while it cannot go, accepted once it can', async () => {
		const ask = (controller: StorefrontAuthController, identifier: string) =>
			refusalOf(controller.requestOtp({ identifier, purpose: 'login' } as never, { ip: '203.0.113.9' } as never));
		const waiting = shop([template('otp_login', 'email', null)]);
		const known = await ask(waiting.controller, 'known@example.test');
		expect(known).toEqual({ refused: 'otp_not_sent' });
		expect(await ask(waiting.controller, 'stranger@example.test')).toEqual(known);
		expect(waiting.lookedUp).not.toHaveBeenCalled();
		expect(waiting.counts.taken).toBe(0);

		const ready = shop([template('otp_login', 'email', 'tpl')]);
		const accepted = await ask(ready.controller, 'known@example.test');
		expect(accepted).toHaveProperty('answer');
		expect(await ask(ready.controller, 'stranger@example.test')).toEqual(accepted);
		await vi.waitFor(() => expect(ready.asked).toHaveBeenCalledTimes(1));
	});
});

describe('the go-live check on messages', () => {
	it('names every message with no approved template or id on a channel it goes on, and none that is switched off', async () => {
		const all = ['otp_register', 'otp_login', 'otp_step_up', 'otp_change_contact', 'tax_invoice'];
		const service = new SetupChecksService(
			{ list: async () => [] } as never,
			{ list: async () => [] } as never,
			{ list: async () => [] } as never,
			{ forMonth: async () => ({ states: [] }) } as never,
			{
				deployEnv: 'staging',
				payments: { ccavenue: { configured: true }, paypal: {} },
				notifications: { provider: 'msg91', msg91AuthKey: 'test-key' },
			} as never,
			null,
			null,
			null,
			null,
			null,
			null,
			{
				list: async () => [
					...all.map((key) => template(key, 'email', 'tpl')),
					template('otp_login', 'sms', 'tpl'),
					template('otp_step_up', 'sms', null),
					// An id typed in before MSG91 approved it.
					{ ...template('otp_register', 'sms', 'tpl'), status: 'pending_approval' },
				],
			} as never,
			{ list: async () => [{ use: 'signin_code', channel: 'sms', on: false }] } as never,
		);
		const rows = (await service.items(new Date('2026-12-24T06:00:00Z'))).filter(
			(item) => item.check === 'message_templates_missing',
		);
		expect(rows.map((row) => row.key).sort()).toEqual(['email', 'sms']);
		const named = (channel: string) =>
			String(rows.find((row) => row.key === channel)?.params['messages']).split(',');
		expect(named('sms')).toEqual(expect.arrayContaining(['signup_code', 'step_up_code', 'new_contact_code']));
		expect(named('sms')).not.toContain('signin_code');
		expect(named('email')).toEqual(expect.arrayContaining(['order_confirmed', 'gift_card_received']));
		// Both invoice emails start switched on in Settings › Communications: the one with its template here is not named,
		// the one without is.
		expect(named('email')).not.toContain('tax_invoice');
		expect(named('email')).toContain('payment_reminder');
	});
});
