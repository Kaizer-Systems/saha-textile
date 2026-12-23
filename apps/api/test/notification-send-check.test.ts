import type { NotificationKind } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ConsoleNotificationAdapter } from '../src/infra/console-notification.adapter';
import { UnavailableNotificationAdapter } from '../src/infra/unavailable-notification.adapter';
import { SandboxNotificationOutbox } from '../src/sandbox/sandbox-outbox.adapters';
import { STOCK_ALERT_STOP_WORDS, stockAlertRunWords } from '../src/worker/stock-alert-run';

const BACK_IN_STOCK: NotificationKind = { channel: 'email', category: 'transactional', templateKey: 'back_in_stock' };
const gate = (on: boolean) => ({ allows: vi.fn(async () => on) });

describe('whether back-in-stock emails may go now, on the adapters without MSG91', () => {
	it('on this computer and in the sandbox, only Settings › Communications stops them, and nothing is recorded', async () => {
		const store = { recordOutbox: vi.fn() };
		for (const make of [
			(g?: ReturnType<typeof gate>) => new ConsoleNotificationAdapter(g ?? null),
			(g?: ReturnType<typeof gate>) => new SandboxNotificationOutbox(store as never, g ?? null),
		]) {
			const off = gate(false);
			await expect(make(off).stoppedNow(BACK_IN_STOCK)).resolves.toBe('suppressed_use_disabled');
			expect(off.allows).toHaveBeenCalledWith('back_in_stock', 'email');
			await expect(make(gate(true)).stoppedNow(BACK_IN_STOCK)).resolves.toBeNull();
			await expect(make().stoppedNow(BACK_IN_STOCK)).resolves.toBeNull();
		}
		expect(store.recordOutbox).not.toHaveBeenCalled();
	});

	it('on a server without the MSG91 key, nothing can go, so nothing is tried', async () => {
		const outbox = { append: vi.fn(), findByIdempotencyKey: vi.fn() };
		await expect(new UnavailableNotificationAdapter(outbox).stoppedNow()).resolves.toBe('no_provider');
		expect(outbox.append).not.toHaveBeenCalled();
	});
});

describe('a back-in-stock run in words', () => {
	it('gives the counts of a run that went through', () => {
		expect(stockAlertRunWords({ sent: 2, held: 1, waiting: 4 })).toBe('Stock alerts: 2 sent, 1 held, 4 waiting');
	});

	it('says why a run was skipped before trying, or stopped part way', () => {
		expect(stockAlertRunWords({ sent: 0, held: 0, waiting: 0, skipped: 'suppressed_plan_limit' })).toBe(
			'Stock alerts skipped, back-in-stock emails are off: the email plan’s limit for this period is reached',
		);
		expect(stockAlertRunWords({ sent: 3, held: 1, waiting: 0, skipped: 'suppressed_channel_disabled' })).toBe(
			'Stock alerts: 3 sent, 1 held, 0 waiting, then stopped, back-in-stock emails are off: transactional email is switched off in Settings › Notifications',
		);
		// Every reason has its words.
		expect(Object.keys(STOCK_ALERT_STOP_WORDS).sort()).toEqual([
			'no_provider',
			'suppressed_channel_disabled',
			'suppressed_plan_limit',
			'suppressed_use_disabled',
			'template_disabled',
		]);
	});
});
