import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoNotificationTemplateRepository } from '@saha-textile/adapters-db-mongo';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';

/**
 * What a step of the message texts judges by is read in the step's own
 * transaction, on the whole API and the replica set: another person's save at that moment is kept, or makes the step run
 * again, and a step finds what it wrote itself.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_reads_shop_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/reads-with-the-step-shop-replica-set.test.ts
 */
const DATABASE = 'saha_textile_reads_shop_test';

describe.skipIf(!canRun())('a step of the shop reads what it judges by with itself', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	describe('a message’s texts, saved by two people at once', () => {
		const templates = new MongoNotificationTemplateRepository();
		const message = { key: 'order_packed', category: 'transactional', name: 'Order packed' } as const;
		const upsert = (over: object) =>
			at(AdminNotificationsService).upsertTemplate(OWNER_ID, { ...message, channel: 'sms', ...over }, null);

		it('keeps the ID the other person typed on the same row', async () => {
			await upsert({ dltHeaderId: 'SAHAT' });
			meanwhile(MongoNotificationTemplateRepository.prototype, 'findByKey', 'after', () =>
				upsert({ msg91SmsTemplateId: 'msg_1' }),
			);
			const saved = await upsert({ dltTemplateId: 'dlt_1' });
			expect(saved).toMatchObject({ dltHeaderId: 'SAHAT', msg91SmsTemplateId: 'msg_1', dltTemplateId: 'dlt_1' });
			expect(await templates.findByKey(message.key, 'sms')).toEqual(saved);
		});

		it('keeps the texts of a message whose name is changed in the form of all its boxes', async () => {
			await upsert({ channel: 'email', emailTemplateId: 'mail_1' });
			meanwhile(MongoNotificationTemplateRepository.prototype, 'findByKey', 'after', () =>
				upsert({ channel: 'email', emailSubject: { en: 'Your order is packed' } }),
			);
			await at(AdminNotificationsService).upsertMessage(
				OWNER_ID,
				{ ...message, name: 'Packed', sms: null, email: null, whatsappTemplateId: null },
				null,
			);
			expect(await templates.findByKey(message.key, 'email')).toMatchObject({
				name: 'Packed',
				emailTemplateId: 'mail_1',
				emailSubject: { en: 'Your order is packed' },
			});
		});
	});
});
