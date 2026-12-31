import { MongoMessageOutboxRepository, MongoWaitingMessageRepository } from '@saha-textile/adapters-db-mongo';
import { Msg91NotificationAdapter } from '@saha-textile/adapters-notifications-msg91';

import { WaitingMessages } from '../src/infra/waiting-messages';

/** What MSG91 was asked to send. */
export interface Asked {
	template: string;
	to: string;
	variables: Record<string, unknown>;
}

/**
 * The messages of an API copy of its own: the waiting list and the send record in the real database, and the real MSG91
 * sender. What MSG91 is asked lands in `asked`; `answer` is what it says (it takes the message unless told otherwise).
 */
export function messagesOfACopy(asked: Asked[], options: { answer?: () => Promise<Response>; off?: boolean } = {}) {
	const notifications = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test', emailDomain: 'example.test' },
		settings: {
			findSettings: async () => (options.off ? { enabled: false } : null),
			reserveUsage: async () => true,
			incrementUsage: async () => {},
			releaseUsage: async () => {},
		} as never,
		templates: {
			findByKey: async (key: string, channel: string) => ({
				key,
				channel,
				status: 'approved',
				emailTemplateId: `tpl_${key}`,
			}),
		} as never,
		outbox: new MongoMessageOutboxRepository(),
		offers: {} as never,
		fetchImpl: (async (_url: string, init: { body: string }) => {
			const { template_id, recipients } = JSON.parse(init.body) as {
				template_id: string;
				recipients: { to: { email: string }[]; variables: Record<string, unknown> }[];
			};
			const [recipient] = recipients;
			asked.push({
				template: template_id.replace('tpl_', ''),
				to: recipient?.to[0]?.email ?? '',
				variables: recipient?.variables ?? {},
			});
			return (await options.answer?.()) ?? Response.json({ status: 'success', data: { unique_id: 'u1' } });
		}) as never,
	});
	return { notifications, waiting: new WaitingMessages(new MongoWaitingMessageRepository()) };
}
