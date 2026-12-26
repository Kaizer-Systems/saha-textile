import type { NotificationTemplate } from '@saha-textile/contracts';
import type { NotificationKind } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Msg91NotificationAdapter, type Msg91NotificationAdapterDeps } from '../src/msg91-notification.adapter.js';

const BACK_IN_STOCK: NotificationKind = { channel: 'email', category: 'transactional', templateKey: 'back_in_stock' };

/**
 * The adapter over a settings row, the message's switch and its template, with every store that writes watched: the
 * check only reads. The consent records are never read by the check, so they are left out.
 */
const build = (options: {
	settings?: {
		enabled?: boolean;
		planLimit: number | null;
		usedThisPeriod: number;
		stoppedAtLimitAt?: string | null;
	} | null;
	/** Settings › Communications; undefined builds the adapter without a gate. */
	allows?: boolean;
	template?: Partial<NotificationTemplate> | null;
}) => {
	const outbox = { append: vi.fn(), claimSend: vi.fn(), updateStatus: vi.fn(), findByIdempotencyKey: vi.fn() };
	const settings = {
		findSettings: vi.fn(async () => (options.settings === undefined ? null : options.settings)),
		reserveUsage: vi.fn(),
		releaseUsage: vi.fn(),
		incrementUsage: vi.fn(),
	};
	const templates = {
		findByKey: vi.fn(async () =>
			options.template === undefined ? { key: 'back_in_stock', status: 'approved' } : options.template,
		),
	};
	const gate = options.allows === undefined ? undefined : { allows: vi.fn(async () => options.allows as boolean) };
	const fetchImpl = vi.fn();
	const adapter = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test' },
		settings,
		templates,
		outbox,
		gate,
		fetchImpl,
	} as unknown as Msg91NotificationAdapterDeps);
	const writes = () => [
		...outbox.append.mock.calls,
		...outbox.claimSend.mock.calls,
		...outbox.updateStatus.mock.calls,
		...settings.reserveUsage.mock.calls,
		...settings.releaseUsage.mock.calls,
		...settings.incrementUsage.mock.calls,
		...fetchImpl.mock.calls,
	];
	return { adapter, settings, templates, gate, writes };
};

describe('whether a kind of message may go now (stoppedNow)', () => {
	it('says nothing stops it when every switch is on, the plan has room and the template is not disabled', async () => {
		const run = build({ settings: { enabled: true, planLimit: 10, usedThisPeriod: 9 }, allows: true });

		await expect(run.adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBeNull();
		expect(run.settings.findSettings).toHaveBeenCalledWith('email', 'transactional');
		expect(run.gate?.allows).toHaveBeenCalledWith('back_in_stock', 'email');
		expect(run.templates.findByKey).toHaveBeenCalledWith('back_in_stock', 'email');
		// Reads only: no outbox row, no place taken in the plan, nothing sent.
		expect(run.writes()).toEqual([]);
	});

	it('goes by the channel’s kill switch first, then the message’s own switch, as a send does', async () => {
		const killed = build({ settings: { enabled: false, planLimit: null, usedThisPeriod: 0 }, allows: false });
		await expect(killed.adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBe('suppressed_channel_disabled');
		expect(killed.gate?.allows).not.toHaveBeenCalled();

		const messageOff = build({ allows: false });
		await expect(messageOff.adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBe('suppressed_use_disabled');
		expect(messageOff.writes()).toEqual([]);
	});

	it('says the plan is used up while the period has no place left', async () => {
		const full = build({ settings: { planLimit: 10, usedThisPeriod: 10 } });
		await expect(full.adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBe('suppressed_plan_limit');
		expect(full.templates.findByKey).not.toHaveBeenCalled();

		// No limit, or no settings row yet: a place, as reserveUsage gives one.
		await expect(
			build({ settings: { planLimit: null, usedThisPeriod: 500 } }).adapter.stoppedNow(BACK_IN_STOCK),
		).resolves.toBeNull();
		await expect(build({ settings: null }).adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBeNull();
	});

	it('never holds a security message at a used-up limit or a channel its limit turned off, only at a person’s switch', async () => {
		const code: NotificationKind = { ...BACK_IN_STOCK, templateKey: 'otp_login' };
		const stopped = '2026-12-24T06:00:00.000Z';
		const usedUp = { planLimit: 10, usedThisPeriod: 10 };
		const template = { key: 'otp_login', status: 'approved' as const };
		await expect(build({ settings: usedUp, template }).adapter.stoppedNow(code)).resolves.toBeNull();
		const offByLimit = build({ settings: { ...usedUp, enabled: false, stoppedAtLimitAt: stopped }, template });
		await expect(offByLimit.adapter.stoppedNow(code)).resolves.toBeNull();
		await expect(offByLimit.adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBe('suppressed_channel_disabled');
		const offByPerson = build({ settings: { ...usedUp, enabled: false, stoppedAtLimitAt: null }, template });
		await expect(offByPerson.adapter.stoppedNow(code)).resolves.toBe('suppressed_channel_disabled');
		await expect(build({ settings: usedUp, allows: false }).adapter.stoppedNow(code)).resolves.toBe(
			'suppressed_use_disabled',
		);
	});

	it('says the template is disabled, and leaves a missing template for the send to fail', async () => {
		await expect(
			build({ template: { key: 'back_in_stock', status: 'disabled' } }).adapter.stoppedNow(BACK_IN_STOCK),
		).resolves.toBe('template_disabled');
		await expect(build({ template: null }).adapter.stoppedNow(BACK_IN_STOCK)).resolves.toBeNull();
	});
});

describe('whether a message of a kind would reach MSG91 now', () => {
	const template = {
		key: 'back_in_stock',
		channel: 'email',
		status: 'approved',
		emailTemplateId: 'back-in-stock-email',
	} as const;

	it('is yes with its switches on and a template that has an MSG91 id on the channel', async () => {
		const run = build({ template });
		await expect(run.adapter.canGo(BACK_IN_STOCK)).resolves.toBe(true);
		expect(run.templates.findByKey).toHaveBeenLastCalledWith('back_in_stock', 'email');
		expect(run.writes()).toEqual([]);
	});

	it('is no while the message is stopped, whatever its template says', async () => {
		await expect(build({ template, allows: false }).adapter.canGo(BACK_IN_STOCK)).resolves.toBe(false);
		await expect(
			build({ template: { ...template, status: 'disabled' } }).adapter.canGo(BACK_IN_STOCK),
		).resolves.toBe(false);
	});

	it('is no without a template, with another channel’s template, or without an id at MSG91', async () => {
		for (const other of [
			null,
			{ ...template, channel: 'sms' as const, msg91SmsTemplateId: 'sms-1' },
			{ ...template, emailTemplateId: null },
		])
			await expect(build({ template: other }).adapter.canGo(BACK_IN_STOCK)).resolves.toBe(false);
	});
});
