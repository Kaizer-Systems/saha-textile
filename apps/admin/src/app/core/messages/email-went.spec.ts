import { describe, expect, it, vi } from 'vitest';

import { emailWords, sayInvited } from './email-went';

import type { MessageWent } from '@saha-textile/contracts';

const transloco = { translate: ((key: string) => key) as never };

describe('what became of an email', () => {
	it('is waiting while it is tried again, and failed once the provider refused it', () => {
		expect(emailWords(transloco, 'waiting')).toBe('email: cofr_state_waiting');
		expect(emailWords(transloco, 'failed')).toBe('email: ord_request_failed');
	});

	it('is said after an invitation: never "sent" for one that did not go', () => {
		const said = (went: MessageWent) => {
			const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
			sayInvited(notifier, transloco, { email: 'new@example.test', went, sent: 'It has gone.' });
			return [notifier.showSuccess.mock.calls, notifier.showError.mock.calls];
		};
		const title = { title: 'new@example.test' };
		expect(said('sent')).toEqual([[['It has gone.']], []]);
		expect(said('waiting')).toEqual([[['email: cofr_state_waiting', title]], []]);
		expect(said('failed')).toEqual([[], [['email_not_sent', title]]]);
		expect(said('not_sent')).toEqual([[], [['email_not_sent', title]]]);
	});
});
