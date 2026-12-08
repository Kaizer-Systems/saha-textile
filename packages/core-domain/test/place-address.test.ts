import { describe, expect, it } from 'vitest';

import { placeAddress } from '../src/company/place-address';

/** Deliver to on a purchase order (brief "Locations, refunds and money from abroad" §1, 7 Dec 2026). */
describe('placeAddress', () => {
	it('adds the city and the State only where the street address does not name them, then the PIN', () => {
		expect(
			placeAddress({
				address: '11/1A, K.B. Bose Road, Barasat, North 24 Parganas',
				city: 'Barasat',
				stateCode: '19',
				pin: '700124',
			}),
		).toBe('11/1A, K.B. Bose Road, Barasat, North 24 Parganas, West Bengal 700124');
		expect(
			placeAddress({
				address: 'Colonel Chowmuhani, Agartala, Tripura',
				city: 'Agartala',
				stateCode: '16',
				pin: '',
			}),
		).toBe('Colonel Chowmuhani, Agartala, Tripura');
		expect(
			placeAddress({ address: ' 12 Jessore Road ', city: 'Madhyamgram', stateCode: '19', pin: '700129' }),
		).toBe('12 Jessore Road, Madhyamgram, West Bengal 700129');
	});

	it('leaves out a blank city and a State code the list does not hold', () => {
		expect(placeAddress({ address: 'Godown 4', city: ' ', stateCode: '99', pin: '700001' })).toBe(
			'Godown 4 700001',
		);
		expect(placeAddress({ address: '', city: '', stateCode: '99', pin: '' })).toBe('');
	});
});
