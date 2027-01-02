import { describe, expect, it } from 'vitest';

import { MessageOutboxStatus, messageWent } from '../src/notification.js';

describe('what became of a message, as staff read it', () => {
	it('is sent only when the provider took it, and waiting while nobody knows yet', () => {
		const went = Object.fromEntries(MessageOutboxStatus.options.map((status) => [status, messageWent(status)]));
		expect(went).toEqual({
			queued: 'waiting',
			sent: 'sent',
			delivered: 'sent',
			undelivered: 'failed',
			failed: 'failed',
			suppressed_channel_disabled: 'not_sent',
			suppressed_no_consent: 'not_sent',
			suppressed_plan_limit: 'not_sent',
			suppressed_use_disabled: 'not_sent',
			suppressed_country_not_offered: 'not_sent',
		});
	});
});
