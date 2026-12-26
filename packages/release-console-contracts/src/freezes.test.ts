import { describe, expect, it } from 'vitest';

import { freezeWords } from './freezes.js';

describe('the warning before a release into a freeze', () => {
	it('says until when and why, and that it may still go on', () => {
		expect(freezeWords({ env: 'Production', until: '2026-12-28T18:00', why: 'Sale event' })).toBe(
			'Production is frozen until Mon, 28 Dec 2026, 18:00: Sale event. You can still go on.',
		);
		expect(freezeWords({ env: 'every environment', until: '2026-12-28T24:00', why: 'Year end. ' })).toBe(
			'Every environment is frozen until Mon, 28 Dec 2026, 24:00: Year end. You can still go on.',
		);
		expect(freezeWords({ env: 'Staging', until: '2026-12-28T24:00', why: '' })).toBe(
			'Staging is frozen until Mon, 28 Dec 2026, 24:00. You can still go on.',
		);
	});
});
