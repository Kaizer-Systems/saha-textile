import type { CommunicationUse } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { communicationUseForTemplate } from '../src/communications/communication-rules';
import { messagesNotReady, SENT_MESSAGES, templateProviderId } from '../src/communications/message-readiness';

type Row = Parameters<typeof messagesNotReady>[0]['templates'][number];

/** The Communications rows of the messages, each switched on for every channel; a gift card has no row there. */
const uses = [...new Set(Object.keys(SENT_MESSAGES).map((key) => communicationUseForTemplate(key)))]
	.filter((key) => key !== null)
	.map((key): CommunicationUse => {
		const cell = { available: true, on: true, risk: 'none' as const };
		return { key, group: 'orders', purpose: 'business', cells: { email: cell, sms: cell, whatsapp: cell } };
	});

const template = (key: string, channel: Row['channel'], over: Partial<Row> = {}): Row => ({
	key,
	channel,
	status: 'approved',
	emailTemplateId: channel === 'email' ? `${key}_id` : null,
	msg91SmsTemplateId: channel === 'sms' ? `${key}_id` : null,
	whatsappTemplateId: null,
	...over,
});
/** Every message the shop sends, approved on every channel it goes on. */
const everyTemplate = () =>
	Object.entries(SENT_MESSAGES).flatMap(([key, channels]) => channels.map((channel) => template(key, channel)));
const without = (key: string, channel: Row['channel']) =>
	everyTemplate().filter((row) => row.key !== key || row.channel !== channel);
const asked = (templates: Row[], switches: Parameters<typeof messagesNotReady>[0]['switches'] = []) =>
	messagesNotReady({ uses, switches, templates });

describe('the messages that cannot go', () => {
	it('names none when every message the shop sends is approved with its id', () => {
		expect(asked(everyTemplate())).toEqual([]);
	});

	it('asks for nothing about a newsletter issue, which nothing sends, while its confirmation is ready', () => {
		// A newsletter issue whose template is off at MSG91 stands in nobody's way.
		const rows = [
			...without('newsletter_issue', 'email'),
			template('newsletter_issue', 'email', { status: 'disabled' }),
		];
		expect(asked(rows)).toEqual([]);
		expect(asked(without('newsletter_confirm', 'email'))).toEqual([{ channel: 'email', messages: ['newsletter'] }]);
	});

	it('names a message by its Communications row, once for two templates of one row, or by its key without a row', () => {
		const rows = everyTemplate().filter(
			(row) =>
				!['sale_announcement', 'new_launch_announcement', 'gift_card_to_give'].includes(row.key) ||
				row.channel !== 'email',
		);
		expect(asked(rows)).toEqual([
			{ channel: 'email', messages: ['gift_card_to_give', 'sale_launch_announcement'] },
		]);
	});

	it('takes a template with no provider id as not ready, on its own channel', () => {
		const rows = [
			...without('order_shipped', 'sms'),
			template('order_shipped', 'sms', { msg91SmsTemplateId: '', emailTemplateId: 'an_email_id' }),
		];
		expect(asked(rows)).toEqual([{ channel: 'sms', messages: ['order_shipped'] }]);
		expect(templateProviderId(template('order_shipped', 'whatsapp', { whatsappTemplateId: 'wa_1' }))).toBe('wa_1');
	});

	it('does not ask for a message that is switched off on a channel', () => {
		const rows = without('order_delivered', 'sms');
		expect(asked(rows)).toEqual([{ channel: 'sms', messages: ['order_delivered'] }]);
		expect(asked(rows, [{ use: 'order_delivered', channel: 'sms', on: false }])).toEqual([]);
	});
});
