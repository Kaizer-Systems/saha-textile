import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { fillEmailTemplateIds } from '../src/migrations/email-template-ids';
import { NotificationTemplateModel } from '../src/models/index';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('email_ids');

/**
 * Migration 0030 against the replica set: email rows with no MSG91 email template ID take `saha_textile_email_<key>`; an ID
 * already set, and SMS and WhatsApp rows, stay as they are; a second run changes nothing. Only this suite's rows
 * are read, and they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('MSG91 email template IDs (rs0)', () => {
	const idOf = async (suffix: string) =>
		(await NotificationTemplateModel.findById(`${P}${suffix}`).lean<{ emailTemplateId?: string | null }>().exec())
			?.emailTemplateId;

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await NotificationTemplateModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('names each email template that has no ID yet, once', async () => {
		const row = (suffix: string, channel: string, extra: Record<string, unknown> = {}) =>
			insertRaw(NotificationTemplateModel, {
				_id: `${P}${suffix}`,
				key: `${P}${suffix}`,
				channel,
				category: 'transactional',
				name: suffix,
				status: 'approved',
				...extra,
			});
		await row('missing', 'email');
		await row('blank', 'email', { emailTemplateId: null });
		await row('named', 'email', { emailTemplateId: 'email_chosen_by_staff' });
		await row('text', 'sms', { emailTemplateId: null });
		await row('chat', 'whatsapp');

		expect(await fillEmailTemplateIds()).toMatch(/^named the MSG91 email template of [1-9]\d* email templates?$/);
		expect(await idOf('missing')).toBe(`saha_textile_email_${P}missing`);
		expect(await idOf('blank')).toBe(`saha_textile_email_${P}blank`);
		expect(await idOf('named')).toBe('email_chosen_by_staff');
		expect(await idOf('text')).toBeNull();
		expect(await idOf('chat')).toBeUndefined();

		await row('later', 'email');
		await NotificationTemplateModel.updateOne(
			{ _id: `${P}later` },
			{ $set: { emailTemplateId: 'email_x' } },
		).exec();
		await fillEmailTemplateIds();
		expect(await idOf('missing')).toBe(`saha_textile_email_${P}missing`);
		expect(await idOf('later')).toBe('email_x');
	});

	it('says when one template was named', async () => {
		// Other suites add email rows of their own meanwhile, so the count of one is given here rather than awaited.
		const spy = vi
			.spyOn(NotificationTemplateModel, 'updateMany')
			.mockReturnValueOnce({ exec: async () => ({ modifiedCount: 1 }) } as never);
		expect(await fillEmailTemplateIds()).toBe('named the MSG91 email template of 1 email template');
		spy.mockRestore();
	});
});
