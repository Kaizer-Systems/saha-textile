import { describe, expect, it } from 'vitest';

import { SetOffSettingWrite } from '../src/index';

/** The standing agreement a business's set-offs stand on: saved whole, or refused by name for each missing part. */
describe('the set-off setting of a business', () => {
	const agreement = {
		mode: 'agreement',
		reference: ' STS/2026/04 ',
		signedOn: '2026-04-01',
		mediaId: 'med_1',
		revision: 3,
	};
	const refused = (sent: Record<string, unknown>) =>
		SetOffSettingWrite.safeParse({ ...agreement, ...sent }).error?.issues.map((issue) => [
			issue.path.join('.'),
			issue.message,
		]);

	it('takes a whole agreement, with or without a last day, and "never" with nothing beside it', () => {
		const whole = { ...agreement, reference: 'STS/2026/04', validUntil: null };
		expect(SetOffSettingWrite.parse(agreement)).toEqual(whole);
		expect(SetOffSettingWrite.parse({ ...agreement, validUntil: '2027-03-31' })).toEqual({
			...whole,
			validUntil: '2027-03-31',
		});
		expect(SetOffSettingWrite.parse({ mode: 'never', revision: 0 })).toEqual({ mode: 'never', revision: 0 });
	});

	it('names the business as it was read, for either answer', () => {
		for (const revision of [undefined, -1]) {
			expect(refused({ revision })?.map(([path]) => path)).toEqual(['revision']);
			expect(SetOffSettingWrite.safeParse({ mode: 'never', revision }).success).toBe(false);
		}
	});

	it('names every part that is missing, empty or null alike', () => {
		const all = [
			['reference', 'setoff_reference_required'],
			['signedOn', 'setoff_signed_on_required'],
			['mediaId', 'setoff_copy_required'],
		];
		for (const nothing of [undefined, null, ''])
			expect(refused({ reference: nothing, signedOn: nothing, mediaId: nothing })).toEqual(all);
		expect(refused({ reference: '   ' })).toEqual([['reference', 'setoff_reference_required']]);
		expect(refused({ mediaId: '' })).toEqual([['mediaId', 'setoff_copy_required']]);
	});

	it('a signing day that is no day is refused as one, not as missing', () => {
		expect(refused({ signedOn: '2026-02-31' })).toEqual([['signedOn', 'date_shape']]);
	});
});
