import { STAFF_ID_TRIES } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { office } from './office-memory';

/** Where a person works and may only look (Users and Roles round 3), and the staff ID made from their name (R2). */

const write = (over: object = {}) =>
	({ worksAt: [] as string[], homeLocationId: null, expectedUpdatedAt: null, ...over }) as never;

/** A card opened now and saved by the owner: it names the copy it was filled from. */
const saveNow = async (o: ReturnType<typeof office>, person: string, card: object) =>
	o.peoplePlaces.save(
		'boss',
		person,
		{ ...card, expectedUpdatedAt: (await o.peoplePlaces.of(person)).updatedAt } as never,
		null,
	);

describe('the places of a person', () => {
	it('are nowhere until given, then saved with an audit row, and not written twice', async () => {
		const o = office();
		expect(await o.peoplePlaces.of('packer')).toMatchObject({ userId: 'packer', worksAt: [], looksAt: [] });
		const card = write({ worksAt: ['loc_a'], looksAt: ['loc_b'] });
		const after = await o.peoplePlaces.save('boss', 'packer', card, 'req_1');
		expect(after).toMatchObject({
			worksAt: ['loc_a'],
			looksAt: ['loc_b'],
			homeLocationId: 'loc_a',
			everyPlace: 'none',
			maySeeAll: false,
			maySwitch: true,
		});
		expect(o.rows).toMatchObject([
			{
				action: 'admin.user.places.change',
				targetUserId: 'packer',
				requestId: 'req_1',
				diffs: [
					{ field: 'worksAt', before: [], after: ['loc_a'] },
					{ field: 'looksAt', before: [], after: ['loc_b'] },
					{ field: 'homeLocationId', before: null, after: 'loc_a' },
					{ field: 'everyPlace', before: 'none', after: 'none' },
				],
			},
		]);
		await o.peoplePlaces.save('boss', 'packer', card, null);
		expect(o.rows).toHaveLength(1);
	});

	it('are not saved from a card filled before somebody else changed them, and a pill moved meanwhile is no change', async () => {
		const o = office();
		await saveNow(o, 'packer', write({ worksAt: ['loc_a', 'loc_b'] }));
		const first = (await o.peoplePlaces.of('packer')).updatedAt;
		await new Promise((done) => setTimeout(done, 2));
		await saveNow(o, 'packer', write({ worksAt: ['loc_a'] }));
		for (const expectedUpdatedAt of [first, null]) {
			const back = write({ worksAt: ['loc_a', 'loc_b'], expectedUpdatedAt });
			expect(await o.refused(o.peoplePlaces.save('boss', 'packer', back, null))).toBe('stale_revision');
		}
		expect((await o.peoplePlaces.of('packer')).worksAt).toEqual(['loc_a']);
		expect(o.rows).toHaveLength(2);
	});

	it('keep what a card from before round 3 does not send, less a location now worked at', async () => {
		const o = office();
		await saveNow(o, 'packer', write({ worksAt: ['loc_a'], looksAt: ['loc_b'] }));
		const card = write({ worksAt: ['loc_a', 'loc_b'], maySwitch: false });
		expect(await saveNow(o, 'packer', card)).toMatchObject({
			worksAt: ['loc_a', 'loc_b'],
			looksAt: [],
			everyPlace: 'none',
			maySwitch: false,
		});
		// Its "may see all" reads as "works at every location", and unticking it takes that away.
		const all = await saveNow(o, 'packer', write({ worksAt: ['loc_a'], maySeeAll: true }));
		expect([all.everyPlace, all.maySeeAll]).toEqual(['work', true]);
		const none = await saveNow(o, 'packer', write({ worksAt: ['loc_a'], maySeeAll: false }));
		expect([none.everyPlace, none.maySeeAll]).toEqual(['none', false]);
		expect((await saveNow(o, 'keeper', write({ worksAt: ['loc_a'] }))).looksAt).toEqual([]);
	});

	it('move the pill only when the location it was on is gone from them', async () => {
		const o = office();
		const on = (over: object) =>
			o.places.set('packer', {
				userId: 'packer',
				worksAt: ['loc_a'],
				looksAt: [],
				homeLocationId: 'loc_a',
				currentLocationId: 'loc_a',
				...over,
			} as never);
		const pill = async (card: never) => (await o.peoplePlaces.save('boss', 'packer', card, null)).currentLocationId;
		on({});
		expect(await pill(write({ worksAt: ['loc_a', 'loc_b'] }))).toBe('loc_a');
		on({});
		expect(await pill(write({ worksAt: ['loc_b'], everyPlace: 'work' }))).toBe('loc_a');
		on({});
		expect(await pill(write({ worksAt: ['loc_b'] }))).toBeNull();
	});

	it('are refused beyond the giver’s own, for a person above them, and by someone no longer active', async () => {
		const o = office();
		const save = (actor: string, person: string, card = write({ worksAt: ['loc_a'] })) =>
			o.refused(o.peoplePlaces.save(actor, person, card, null));
		expect(await save('keeper', 'packer')).toBe('places_beyond_own');
		expect(await save('keeper', 'boss')).toBe('person_above_you');
		expect(await save('boss', 'packer', write({ worksAt: ['loc_off'] }))).toBe('location_unknown');
		expect(await save('boss', 'nobody')).toBe('user_not_found');
		expect(await save('nobody', 'packer')).toBe('Your account is not active');
		o.hire('away', 'r_admin', { status: 'disabled' });
		expect(await save('away', 'packer')).toBe('Your account is not active');
		// One's own places follow the same rule.
		expect(await save('boss', 'boss')).toBe('not refused');
	});
});

describe('a staff ID', () => {
	const claim = (o: ReturnType<typeof office>, firstName = 'Test', surname = 'Person') =>
		o.staffIds.reserve({ firstName, surname, reservedFor: 'invite', refId: 'inv_1' });

	it('is four letters of the name and four digits, passing over a name that already signs in, or a number taken', async () => {
		const o = office();
		o.reservations.signInNameTaken.mockResolvedValueOnce(true);
		o.reservations.reserve.mockResolvedValueOnce(false);
		expect(await claim(o)).toMatch(/^pete\d{4}$/);
		expect([o.reservations.signInNameTaken.mock.calls.length, o.reservations.reserve.mock.calls.length]).toEqual([
			3, 2,
		]);
	});

	it('needs English letters, and gives up in words after its tries', async () => {
		const o = office();
		expect(await o.refused(claim(o, 'পরীক্ষা', ''))).toBe('staff_id_needs_english_name');
		o.reservations.signInNameTaken.mockResolvedValue(true);
		expect(await o.refused(claim(o))).toBe('staff_id_unavailable');
		expect(o.reservations.signInNameTaken).toHaveBeenCalledTimes(STAFF_ID_TRIES);
	});
});
