import { valueCorrections } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it } from 'vitest';

import { AttributeChangeModel } from '../src/models/index';
import { MongoAttributeChangeRepository } from '../src/repositories/attribute-change.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { ownDatabase } from './own-database';

const at = (minute: number) => new Date(Date.UTC(2027, 0, 2, 4, minute));

describe.runIf(hasMongoEnv())('the changes of attributes that products have yet to follow', () => {
	ownDatabase('attribute_changes');
	const changes = new MongoAttributeChangeRepository();
	const tx = new MongoTransactionManager();

	beforeEach(async () => {
		await AttributeChangeModel.deleteMany({});
	});

	it('are followed one after the other, each from its first product on', async () => {
		await changes.ask('colour', [], at(1));
		await changes.ask('colour', [{ termCode: 'red', was: { hex: '#a' }, becomes: { hex: '#b' } }], at(2));
		const first = (await changes.first('colour'))!;
		expect(first).toEqual({ id: expect.stringMatching(/^atc_/), corrections: [], after: '' });
		await changes.moveOn(first.id, 'prd_7');
		expect(await changes.first('colour')).toEqual({ ...first, after: 'prd_7' });
		await changes.end(first.id);
		expect(await changes.first('colour')).toMatchObject({ corrections: [{ termCode: 'red' }], after: '' });
		// Asked again while one waits: behind it, whatever the clock of the server says.
		await changes.ask('colour', [], at(0));
		expect(await changes.first('colour')).toMatchObject({ corrections: [{ termCode: 'red' }] });
	});

	it('keep a correction word for word, also a second line, and a field that was or is not there', async () => {
		const corrections = valueCorrections(
			[{ code: 'red', hex: '#b00020', swatchAssetId: 'med_1', subLabel: { en: 'Soft' } }],
			[{ code: 'red', swatchAssetId: 'med_2', swatchVersionId: 'cut_2', subLabel: { en: 'Soft', bn: 'নরম' } }],
		);
		expect(corrections).toHaveLength(3);
		await changes.ask('colour', corrections, at(1));
		const read = (await changes.first('colour'))!.corrections;
		expect(read).toStrictEqual(corrections);
	});

	it('name their attributes, the longest waiting first, until the attribute is deleted', async () => {
		await changes.ask('size', [], at(2));
		await changes.ask('colour', [], at(1));
		await changes.ask('colour', [], at(3));
		expect(await changes.waiting()).toEqual(['colour', 'size']);
		await changes.endAll('colour');
		expect([await changes.waiting(), await changes.first('colour')]).toEqual([['size'], null]);
	});

	it('are written in the step that asks for them, or not at all', async () => {
		await expect(
			tx.withTransaction(async (context) => {
				await changes.ask('colour', [], at(1), context);
				expect(await changes.first('colour', context)).not.toBeNull();
				throw new Error('the step is refused');
			}),
		).rejects.toThrow('the step is refused');
		expect(await changes.waiting()).toEqual([]);
	});
});
