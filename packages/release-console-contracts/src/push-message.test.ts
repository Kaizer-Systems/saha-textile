import { describe, expect, it } from 'vitest';

import * as index from './index.js';
import { pushActionSchema, pushLevelSchema, pushMessageSchema } from './push-message.js';

const message = {
	v: 1,
	kind: 'clear',
	tag: 'alert-7',
	title: 'Staging · critical',
	body: 'The shop API stopped answering.',
	level: 'critical',
	url: '/console/devices',
	actions: [],
	token: 't'.repeat(400),
	badge: 0,
	quiet: true,
};

describe('a push message', () => {
	it('keeps every field it was sent', () => {
		expect(pushMessageSchema.parse(message)).toEqual(message);
		expect(pushLevelSchema.options).toEqual(['critical', 'warning', 'info']);
		expect(pushActionSchema.options).toEqual(['acknowledge', 'open', 'snooze']);
	});

	it.each([
		['another version', { v: 2 }],
		['another kind', { kind: 'hide' }],
		['an empty tag', { tag: '' }],
		['a tag over 64 characters', { tag: 'a'.repeat(65) }],
		['a title over 120 characters', { title: 'a'.repeat(121) }],
		['a body over 240 characters', { body: 'a'.repeat(241) }],
		['another level', { level: 'notice' }],
		['a page on another site', { url: 'https://evil.test/' }],
		['a page address over 400 characters', { url: `/${'a'.repeat(400)}` }],
		['an unknown button', { actions: ['delete'] }],
		['more than three buttons', { actions: ['open', 'open', 'open', 'open'] }],
		['a token over 400 characters', { token: 't'.repeat(401) }],
		['a negative count', { badge: -1 }],
		['a count that is not whole', { badge: 1.5 }],
		['a quiet flag that is not true or false', { quiet: 'yes' }],
	])('refuses %s', (_, change) => {
		expect(pushMessageSchema.safeParse({ ...message, ...change }).success).toBe(false);
	});

	it('passes through the package index as types only, so the index never loads zod/mini', () => {
		expect('pushMessageSchema' in index).toBe(false);
		expect('pushLevelSchema' in index).toBe(false);
		expect('pushActionSchema' in index).toBe(false);
	});
});
