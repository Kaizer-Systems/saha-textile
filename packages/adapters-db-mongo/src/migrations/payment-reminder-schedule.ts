import { OrderSettings } from '@saha-textile/contracts';

import { NotificationTemplateModel, SiteSettingModel } from '../models/index';
import { PAYMENT_REMINDER_EMAIL_TEMPLATE } from '../seed/notification-templates';

/** The three numbers the payment reminders of a tax invoice on credit were first kept as. */
const OLD_KEYS = ['daysBefore', 'daysAfter', 'repeatEveryDays'] as const;
const at = (key: string) => `value.creditReminders.${key}`;

/** What the settings hold when the write below finds them: its filter asks for one of the three numbers. */
type Stored = { value: { creditReminders: Record<string, unknown> } };

/** The reminders' settings take the schedule's own shape; says what the old numbers were. */
async function reshapeReminderSettings(): Promise<string> {
	const start = OrderSettings.parse({}).creditReminders;
	// One write that reads and changes the record together: a number already in the new shape is kept, a missing one
	// starts at the setting's own starting value (the contract's, never a figure written here), the old three go.
	const before = await SiteSettingModel.findOneAndUpdate(
		{
			_id: 'orders.settings',
			$or: [
				{ 'value.creditReminders.daysBefore': { $exists: true } },
				{ 'value.creditReminders.daysAfter': { $exists: true } },
				{ 'value.creditReminders.repeatEveryDays': { $exists: true } },
			],
		},
		[
			{
				$set: Object.fromEntries(
					Object.entries(start).map(([key, value]) => [
						at(key),
						{ $ifNull: ['$' + at(key), { $literal: value }] },
					]),
				),
			},
			{ $unset: OLD_KEYS.map(at) },
		],
		{ returnDocument: 'before', updatePipeline: true },
	)
		.lean<Stored>()
		.exec();
	if (!before) return 'no order settings hold the first payment reminder numbers';
	const old = before.value.creditReminders;
	const were = OLD_KEYS.map((key) => `${key} ${String(old[key] ?? 'not set')}`).join(', ');
	return `the payment reminder settings follow the schedule from the first send; the numbers they held (${were}) are not carried over`;
}

/**
 * The email row the reminder is sent through, when the message has none: a send without it fails. The row is written as it
 * stood on the day of this step, waiting for MSG91; first-run setup writes it approved now, and step 0131 brings this one
 * to the same.
 */
async function addPaymentReminderTemplate(now: Date): Promise<string> {
	const { id, key, channel, ...row } = PAYMENT_REMINDER_EMAIL_TEMPLATE;
	const rest = { ...row, status: 'pending_approval' as const };
	const result = await NotificationTemplateModel.collection
		.updateOne(
			{ key, channel },
			{ $setOnInsert: { _id: id as never, ...rest, createdAt: now, updatedAt: now } },
			{ upsert: true },
		)
		// Two runners inserting the one row at the same moment: the second finds it there.
		.catch((error: unknown) => {
			if ((error as { code?: number }).code === 11000) return { upsertedCount: 0 };
			throw error;
		});
	return result.upsertedCount
		? `added the payment reminder email row (${rest.emailTemplateId}, ${rest.status})`
		: 'the payment reminder email row is already there';
}

/**
 * Migration 0072 (owner, 24 Dec 2026): the payment reminders of a tax invoice on credit follow the day it was first
 * sent, by `OrderSettings.creditReminders` (a weekly gap, the days before the due day, the due day, the gap past it).
 *
 * 1. Order settings saved with the first three numbers (`daysBefore`, `daysAfter`, `repeatEveryDays`) lose them and get
 *    each number of the new shape they lack; the sending hours stay as saved. What the three were is said, not carried:
 *    the new schedule has no place for them.
 * 2. The message `payment_reminder` gets its email row, waiting for MSG91's approval, on a database that has none. The
 *    message's switch (Settings › Communications) is not touched. The template's name is written once and kept as set
 *    on purpose: it names a template registered at MSG91; staff change it in Settings › Notifications.
 *
 * Safe to run twice, and by two runners at once: the settings are written only while they hold one of the old numbers,
 * and the row only when the message has none on email (a unique key), so a second run changes nothing and a row or a
 * number staff set stays.
 */
export async function followFirstSendForPaymentReminders(now: () => Date = () => new Date()): Promise<string> {
	return [await reshapeReminderSettings(), await addPaymentReminderTemplate(now())].join('; ');
}
