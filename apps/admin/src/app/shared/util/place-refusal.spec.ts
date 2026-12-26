import { describe, expect, it } from 'vitest';

import { placeRefusalKey } from './place-refusal';

const refused = (issue: Record<string, unknown>) => ({ error: { error: { issues: [issue] } } });

describe('the words of a refusal by place', () => {
	it('names each of the place guard’s refusals', () => {
		expect(placeRefusalKey(refused({ code: 'location_out_of_scope' }))).toBe(
			'location_problem_location_out_of_scope',
		);
		expect(placeRefusalKey(refused({ code: 'location_needed' }))).toBe('location_problem_location_needed');
	});

	it('says a figure of the whole company needs every location', () => {
		expect(placeRefusalKey(refused({ code: 'location_out_of_scope', params: { every: 1 } }))).toBe(
			'location_problem_every_location_needed',
		);
	});

	it('leaves any other failure to its own words', () => {
		expect(placeRefusalKey(refused({ code: 'stale_revision', params: { every: 1 } }))).toBeNull();
		expect(placeRefusalKey(new Error('down'))).toBeNull();
	});
});
