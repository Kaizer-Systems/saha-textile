import { describe, expect, it } from 'vitest';

import { pushInboxSchema } from './push-inbox.js';

describe('the console’s news that is not an alert (P7)', () => {
	it('reads an item and refuses one without its words', () => {
		const item = {
			id: 'deploy-1-finished',
			kind: 'deploy-finished',
			where: 'Staging',
			what: 'deploy finished',
			body: 'A deploy finished.',
			url: '/p/p1/r/r1/deploy',
			at: '2026-12-07T08:14:00.000Z',
		};
		expect(pushInboxSchema.parse({ items: [item] }).items[0]).toEqual(item);
		expect(pushInboxSchema.safeParse({ items: [{ ...item, what: undefined }] }).success).toBe(false);
	});
});
