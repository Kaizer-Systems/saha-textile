import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { readCounterPhonesAsNumbers } from '../src/migrations/counter-phones-as-numbers';
import { OrderModel } from '../src/models/order.model';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** Migration 0140 on a real replica set: bills of before with the phone as typed, on a test database only. */
describe.runIf(hasMongoEnv())('migration 0140: counter phones as numbers', () => {
	const P = runPrefix('phones');
	const NO_WORD = 'UNDEFINEDUNDEFINED';
	const put = (id: string, mobile: unknown, searchKeys?: string[]) =>
		OrderModel.collection.insertOne({
			_id: `${P}${id}`,
			orderNumber: `${P}${id}`,
			revision: 3,
			attention: ['kept'],
			buyer: { name: 'Shreya Ghosh', mobile },
			...(searchKeys ? { searchKeys } : {}),
		} as never);
	const read = (id: string) => OrderModel.collection.findOne({ _id: `${P}${id}` as never });
	const clear = () => OrderModel.collection.deleteMany({ _id: { $regex: `^${P}` } as never });

	beforeAll(async () => {
		await connectMongo();
		// Another file's bills would be counted too.
		await readCounterPhonesAsNumbers();
	});
	afterAll(async () => {
		await clear();
		await disconnectMongo();
	});

	it('puts each phone and its search words right, keeps every other word, and names what it can’t read', async () => {
		await put('a', '98311 22334', ['SHREYA', NO_WORD, 'RENAMED']);
		await put('b', '+44 7700 900123');
		await put('c', '98311 2233', ['SHREYA', NO_WORD]);
		await put('d', '', ['SHREYA']);
		await put('e', { countryCallingCode: '91', number: '9000000001' }, ['SHREYA', '9000000001']);
		const right = await read('e');

		const said = await readCounterPhonesAsNumbers();
		expect(said).toMatch(/^3 counter bills keep their buyer’s phone as a number now\. Not a phone number/);
		expect(said).toContain(`${P}c`);
		expect(said).not.toContain('98311');
		expect(await read('a')).toEqual({
			_id: `${P}a`,
			orderNumber: `${P}a`,
			revision: 3,
			attention: ['kept'],
			buyer: { name: 'Shreya Ghosh', mobile: { countryCallingCode: '91', number: '9831122334' } },
			searchKeys: ['SHREYA', 'RENAMED', '9831122334', '919831122334'],
		});
		expect(await read('b')).toMatchObject({
			buyer: { mobile: { countryCallingCode: '44', number: '7700900123' } },
			searchKeys: ['7700900123', '447700900123'],
		});
		expect(await read('c')).toMatchObject({ buyer: { mobile: '98311 2233' }, searchKeys: ['SHREYA', '983112233'] });
		expect(await read('d')).toMatchObject({ buyer: { mobile: null }, searchKeys: ['SHREYA'] });
		expect(await read('e')).toEqual(right);

		const again = await readCounterPhonesAsNumbers();
		expect(again).toMatch(/^0 counter bills keep/);
		expect(await read('c')).toMatchObject({ searchKeys: ['SHREYA', '983112233'] });
	});

	it('names fifty and counts the rest, and says nothing of a person’s work when there is none', async () => {
		await clear();
		await put('one', '98311 22335');
		expect(await readCounterPhonesAsNumbers()).toBe('1 counter bill keeps its buyer’s phone as a number now');
		for (let at = 0; at < 52; at += 1) await put(`x${String(at).padStart(2, '0')}`, 'no phone');
		const said = await readCounterPhonesAsNumbers();
		expect(said).toContain(`${P}x49, and 2 more`);
		expect(said).not.toContain(`${P}x50`);
	});
});
