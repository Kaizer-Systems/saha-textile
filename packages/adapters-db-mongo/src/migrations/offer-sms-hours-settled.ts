import { createHash } from 'node:crypto';

import type { PromotionalSmsHoursRule } from '@saha-textile/contracts';
import { COUNTRY_HOLIDAYS, PROMOTIONAL_SMS_HOURS } from '@saha-textile/core-domain';

import { PromotionalSmsHoursModel, type PromotionalSmsHoursDoc } from '../models/index';
import {
	MongoCountryHolidaysRepository,
	MongoPromotionalSmsHoursRepository,
} from '../repositories/sms-send-window.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/**
 * The entries of the offer SMS hours as they were first put in (24 Dec 2026, before Settings › Offer SMS hours), each
 * with the fingerprint of its hours, dates and words. An entry with another fingerprint was changed by a person.
 */
const FIRST_ENTRIES: Readonly<Record<string, string>> = {
	'IN-2018-07-19': 'cda98050967dcafc',
	'default-2026-12-24': '9b8739b47bc4edef',
	'US-2026-12-24': '1d14143a31c4ffd9',
	'FR-2026-12-24': '966779421d9baaa9',
	'IT-2026-12-24': '831fea4d58e9b351',
	'BR-2026-12-24': 'db9018f0a07bc393',
	'CO-2026-12-24': '11b9975bffdaeac8',
	'CL-2026-12-24': '3939975eb9f3ecc9',
	'ZA-2026-12-24': 'bab980142d241ef7',
	'EG-2026-12-24': 'ee95f1a1d19659b0',
	'SA-2026-12-24': '9eb01b848b383464',
	'AE-2026-12-24': '4754386f86a16572',
	'QA-2026-12-24': '225e7a5cad420792',
	'JO-2026-12-24': 'cb3043098084824c',
	'OM-2026-12-24': 'afb0e7493b062e2b',
	'KZ-2026-12-24': '0e16a233a889e8c0',
	'MY-2026-12-24': '5f8a2042b6b19f20',
	'TH-2026-12-24': '0ad36107d93c7035',
	'VN-2026-12-24': '3e49dfdab10df172',
	'TW-2026-12-24': '3aba65d6e9a8b16c',
	'CN-2026-12-24': 'e5731cfa50a9c133',
	'KR-2026-12-24': '49a56257330732c4',
	'PH-2026-12-24': '6cfe383cef77de69',
	'MW-2026-12-24': 'bc01bdd3748ce8ea',
	'KE-2026-12-24': 'ec6399a86f79f1df',
	'NG-2026-12-24': '3f89d6db4907e113',
	'LK-2026-12-24': 'edc69ccf3e82c4ba',
	'BD-2026-12-24': '446f1306f815e761',
	'KH-2026-12-24': '0ad93aa82090034f',
};

/** The fingerprint of what an entry says: its country, dates, hours, holidays, doubt, note and source. */
export const smsHoursFingerprint = (
	entry: Pick<
		PromotionalSmsHoursRule | PromotionalSmsHoursDoc,
		'country' | 'from' | 'to' | 'windows' | 'noPublicHolidays' | 'uncertain' | 'note' | 'source'
	>,
): string => {
	const windows = entry.windows.map((window) => [[...window.days], window.startMinute, window.endMinute]);
	const { country, from, to, noPublicHolidays, uncertain, note, source } = entry;
	const words = JSON.stringify([country, from, to, windows, noPublicHolidays, uncertain, note, source]);
	return createHash('sha256').update(words).digest('hex').slice(0, 16);
};

/**
 * Migration 0110 (owner, 24 Dec 2026: the stricter reading for all seven uncertain countries; Saudi Arabia's Ramadan
 * hours; the public holidays): brings a database that already holds the first entries to what a new one starts with.
 * An entry still as it was put in gets what the page shows of it (what its rules allow, its basis, source and limit), and
 * its country the entries that follow it: India 10:00-21:00 and Sri Lanka 09:00-19:00 from 25 Dec 2026 (the entries
 * before them end on the 24th), and Saudi Arabia's Ramadan of 2027. Its hours up to today do not change. Then the
 * countries with no entry at all, and the holiday lists of a year with no date, are added as at every start.
 *
 * Safe to run twice: an entry brought up to date no longer has the first fingerprint. An entry a person changed, and its
 * country, are left as they are and named.
 */
export async function settleOfferSmsHours(): Promise<string> {
	const { updated, followed, left } = await new MongoTransactionManager().withTransaction(async (context) => {
		const session = sessionFrom(context);
		const docs = await PromotionalSmsHoursModel.find({}, null, { session })
			.sort({ _id: 1 })
			.lean<PromotionalSmsHoursDoc[]>()
			.exec();
		const stored = new Set(docs.map((doc) => doc._id));
		const done = { updated: 0, followed: [] as string[], left: [] as string[] };
		for (const { key, ...entry } of PROMOTIONAL_SMS_HOURS) {
			const first = FIRST_ENTRIES[key];
			const doc = docs.find((one) => one._id === key);
			if (!first || !doc) continue;
			const now = smsHoursFingerprint(doc);
			if (now === smsHoursFingerprint(entry) && doc.basis) continue;
			if (now !== first) {
				done.left.push(key);
				continue;
			}
			await PromotionalSmsHoursModel.updateOne({ _id: key }, { $set: entry }, { session }).exec();
			done.updated += 1;
			const followers = PROMOTIONAL_SMS_HOURS.filter(
				(one) => one.country === entry.country && !FIRST_ENTRIES[one.key] && !stored.has(one.key),
			);
			await PromotionalSmsHoursModel.insertMany(
				followers.map(({ key: id, ...values }) => ({
					...values,
					_id: id,
					createdAt: new Date(),
					addedBy: null,
				})),
				{ session },
			);
			done.followed.push(...followers.map((one) => one.key));
		}
		return done;
	});
	const added = await new MongoPromotionalSmsHoursRepository().seed(PROMOTIONAL_SMS_HOURS);
	const holidays = await new MongoCountryHolidaysRepository().seed(COUNTRY_HOLIDAYS);
	const parts = [
		`${updated} entries brought up to date`,
		followed.length ? `added after them: ${followed.join(', ')}` : 'none added after them',
		`${added} starting entries and ${holidays} public holidays added`,
	];
	if (left.length) parts.push(`left as a person changed them: ${left.join(', ')}`);
	return parts.join('; ');
}
