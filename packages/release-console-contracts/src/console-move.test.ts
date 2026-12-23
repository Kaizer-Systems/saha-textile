import { describe, expect, it } from 'vitest';

import {
	MOVE_PART_BYTES,
	consoleMoveAddressSchema,
	consoleMoveBriefSchema,
	consoleMoveStatusSchema,
	moveCopyFactsSchema,
	moveCopySchema,
	moveInDoneSchema,
	moveInFinishSchema,
	moveInPartSchema,
	moveInStartSchema,
	moveInStartedSchema,
	movePinSchema,
} from './index.js';

const SHA = 'a'.repeat(64);
const copy = {
	id: 'copy-20261206-0930',
	at: '2026-12-06T09:30:00.000Z',
	bytes: 1000,
	sha256: SHA,
	parts: 1,
	partBytes: MOVE_PART_BYTES,
	tables: { fleet_samples: 12, alerts: 2 },
	agents: { 'staging/saha-textile-staging': '2026-12-06T09:29:30.000Z', 'production/web-1': null },
};

describe('moving the console between its server and the Mac', () => {
	it('says which console this is and whether it takes the agents’ frames', () => {
		const brief = {
			consoleId: 'c1',
			state: 'moved-out',
			since: '2026-12-06T09:30:00.000Z',
			readsFleetFromServer: false,
		};
		expect(consoleMoveBriefSchema.parse(brief)).toEqual(brief);
		expect(consoleMoveBriefSchema.safeParse({ ...brief, state: 'asleep' }).success).toBe(false);
	});

	it('describes a copy, and the whole state around it', () => {
		expect(moveCopySchema.parse(copy).agents['production/web-1']).toBeNull();
		expect(moveCopySchema.safeParse({ ...copy, id: '../x' }).success).toBe(false);
		expect(moveCopySchema.safeParse({ ...copy, sha256: 'xyz' }).success).toBe(false);
		const status = consoleMoveStatusSchema.parse({
			consoleId: 'c1',
			state: 'active',
			since: null,
			readsFleetFromServer: false,
			copy: null,
			lastIn: { at: copy.at, from: 'c0', before: 'before-x.db', tables: { alerts: 2 } },
			agents: [{ environment: 'staging', server: 'saha-textile-staging', lastAt: null }],
		});
		expect(status.lastIn?.from).toBe('c0');
		// Older answers say nothing of where the console runs, its size, or where a copy came from.
		expect(status).toMatchObject({ runsOn: 'mac', bytes: 0, lastIn: { fromRunsOn: null } });
	});

	it('says where the public address reaches, and what a copy holds before it comes in', () => {
		expect(consoleMoveAddressSchema.parse({ url: null, reaches: null, other: null }).url).toBeNull();
		expect(
			consoleMoveAddressSchema.parse({
				url: 'https://console.example.com',
				reaches: 'other',
				other: { state: 'moved-out', since: copy.at },
			}).other?.state,
		).toBe('moved-out');
		expect(consoleMoveAddressSchema.safeParse({ url: null, reaches: 'there', other: null }).success).toBe(false);
		const facts = {
			from: 'c0',
			madeAt: copy.at,
			runsOn: 'server',
			tables: { alerts: 2 },
			version: 8,
			here: 8,
			newer: [{ agent: 'staging/mac-test', here: '2026-12-06T10:02:00.000Z', copy: null }],
		};
		expect(moveCopyFactsSchema.parse(facts)).toEqual(facts);
		expect(moveCopyFactsSchema.safeParse({ ...facts, runsOn: 'cloud' }).success).toBe(false);
	});

	it('asks for the PIN at every step and checks an upload’s size, hash and parts', () => {
		expect(movePinSchema.safeParse({ pin: '123' }).success).toBe(false);
		expect(moveInStartSchema.parse({ pin: '135790', bytes: 10, sha256: SHA }).bytes).toBe(10);
		// An upload changes nothing; the PIN is asked when it is brought in.
		expect(moveInStartSchema.parse({ bytes: 10, sha256: SHA }).pin).toBeUndefined();
		expect(moveInStartSchema.safeParse({ pin: '135790', bytes: 0, sha256: SHA }).success).toBe(false);
		expect(moveInStartedSchema.parse({ id: 'in-12345678', parts: 2, partBytes: 5 }).parts).toBe(2);
		expect(moveInPartSchema.safeParse({ data: 'x'.repeat(Math.ceil(MOVE_PART_BYTES / 3) * 4 + 1) }).success).toBe(
			false,
		);
		expect(moveInFinishSchema.parse({ pin: '135790' }).force).toBe(false);
		expect(moveInDoneSchema.parse({ from: null, tables: {}, before: 'before-x.db' }).from).toBeNull();
	});
});
