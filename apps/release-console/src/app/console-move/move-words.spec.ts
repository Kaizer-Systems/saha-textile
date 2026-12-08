import { describe, expect, it } from 'vitest';

import {
	FLEET_REASON,
	bannerWords,
	cardNote,
	cardRows,
	clock,
	consoleOn,
	count,
	holdsWords,
	hostOf,
	many,
	mb,
	minute,
	reachOf,
	sidesOf,
	stamp,
	stampUtc,
	versionWords,
} from './move-words';

import type { ConsoleMoveAddress, ConsoleMoveStatus, MoveCopy } from '@saha-textile/release-console-contracts';

const SINCE = new Date(2026, 11, 6, 9, 31).toISOString();
const LAST = new Date(2026, 11, 6, 10, 42, 7).toISOString();
const TODAY = new Date(2026, 11, 6, 11, 0);
const URL_ = 'https://console.sahatextile.com';
const COPY: MoveCopy = {
	id: 'copy-20261206-093012-abc123',
	at: SINCE,
	bytes: 212_000_000,
	sha256: 'a'.repeat(64),
	parts: 9,
	partBytes: 24 * 1024 * 1024,
	tables: {},
	agents: {},
};
const status = (over: Partial<ConsoleMoveStatus> = {}): ConsoleMoveStatus => ({
	consoleId: 'c-mac',
	state: 'active',
	since: SINCE,
	readsFleetFromServer: false,
	runsOn: 'mac',
	bytes: 210_000_000,
	copy: null,
	lastIn: { at: SINCE, from: 'c-server', fromRunsOn: 'server', before: 'before-x.db', tables: {} },
	agents: [
		{ environment: 'staging', server: 'mac-test', lastAt: LAST },
		{ environment: 'staging', server: 'b', lastAt: null },
		{ environment: 'production', server: 'c', lastAt: new Date(2026, 11, 6, 9, 0).toISOString() },
	],
	...over,
});
const address = (over: Partial<ConsoleMoveAddress> = {}): ConsoleMoveAddress => ({
	url: URL_,
	reaches: 'here',
	other: null,
	...over,
});

describe('the move card’s words (move brief D1–D6)', () => {
	it('writes moments, sizes and counts as the pictures do', () => {
		expect(stamp(SINCE)).toBe('6 Dec 2026 09:31');
		expect(stampUtc('2026-12-06T09:30:12.000Z')).toBe('6 Dec 2026 09:30 UTC');
		expect(clock(LAST)).toBe('10:42:07');
		expect(minute(LAST)).toBe('10:42');
		expect(mb(212_000_000)).toBe('212 MB');
		expect(mb(10)).toBe('1 MB');
		expect(count(2148310)).toBe('2,148,310');
		expect(hostOf(URL_)).toBe('console.sahatextile.com');
		expect(hostOf(null)).toBe('its address');
	});

	it('names each side from where the console runs', () => {
		expect(sidesOf('mac')).toMatchObject({ here: 'this Mac', moveTo: 'Move to its server…' });
		expect(sidesOf('server')).toMatchObject({ here: 'this server', moveTo: 'Move to the Mac…' });
		expect(consoleOn('server')).toBe('the console on its server');
		expect(consoleOn('mac')).toBe('the console on the Mac');
		expect(consoleOn(null)).toBe('another console');
	});

	it('says where the address reaches: a page opened there was served here', () => {
		expect(reachOf(null, URL_)).toBeNull();
		expect(reachOf(address({ url: null, reaches: null }), URL_)).toBeNull();
		expect(reachOf(address({ reaches: 'sign-in' }), URL_)).toBe('here');
		expect(reachOf(address({ reaches: 'nobody' }), 'http://localhost:4400')).toBe('nobody');
	});

	it('draws D1: holds the data, its address, its agents and the other console', () => {
		expect(
			cardRows(status(), address({ reaches: 'other', other: { state: 'moved-out', since: SINCE } }), '', TODAY),
		).toEqual([
			['Runs on', 'this Mac'],
			['Holds the data', 'since 6 Dec 2026 09:31 · brought in from the console on its server'],
			['Its address', 'console.sahatextile.com · reaches the console on its server'],
			['The agents', '3 send here · last frame 10:42:07'],
			['The console on its server', 'handed its data over · 6 Dec 2026 09:31'],
		]);
		const rows = (s: Partial<ConsoleMoveStatus>, a: ConsoleMoveAddress | null, page = '') =>
			Object.fromEntries(cardRows(status(s), a, page, TODAY));
		expect(rows({}, address(), '')).toMatchObject({ 'Its address': 'console.sahatextile.com · reaches this Mac' });
		expect(rows({}, address({ reaches: 'nobody' }))['Its address']).toBe(
			'console.sahatextile.com · answers nobody',
		);
		expect(rows({}, address({ reaches: 'sign-in' }))['Its address']).toMatch(/Access asks for a sign-in/);
		expect(rows({}, address({ other: { state: 'active', since: null } }))['The console on its server']).toBe(
			'takes the agents too',
		);
		expect(rows({}, address({ other: { state: 'moved-out', since: null } }))['The console on its server']).toBe(
			'handed its data over',
		);
		// No address known, no copy ever brought in, never moved.
		expect(cardRows(status({ since: null, lastIn: null, agents: [] }), null, '', TODAY)).toEqual([
			['Runs on', 'this Mac'],
			['Holds the data', 'since it first started'],
			['The agents', 'none linked yet'],
		]);
		expect(
			rows({ lastIn: null, agents: [{ environment: 's', server: 'a', lastAt: null }] }, null)['The agents'],
		).toBe('1 send here · no frame yet');
		expect(
			rows(
				{ agents: [{ environment: 's', server: 'a', lastAt: new Date(2026, 11, 1, 8, 5).toISOString() }] },
				null,
			)['The agents'],
		).toBe('1 send here · last frame 1 Dec 2026 08:05');
		expect(rows({ readsFleetFromServer: true }, null)['The agents']).toBe('read from the console on its server');
		// Holds the data since it last took it: a copy brought in into a console that never moved, or taken back later.
		expect(rows({ since: null }, null)['Holds the data']).toBe(
			'since 6 Dec 2026 09:31 · brought in from the console on its server',
		);
		expect(rows({ since: new Date(2026, 11, 6, 9, 45).toISOString() }, null)['Holds the data']).toBe(
			'since 6 Dec 2026 09:45',
		);
		// On the server, a copy brought in from the Mac.
		expect(
			rows(
				{
					runsOn: 'server',
					lastIn: { at: SINCE, from: 'c-mac', fromRunsOn: 'mac', before: 'b.db', tables: {} },
				},
				null,
			)['The console on the Mac'],
		).toBe('handed its data over');
	});

	it('draws D4: a console that handed over, with its copy while it is there', () => {
		const out = status({ state: 'moved-out', copy: COPY });
		expect(cardRows(out, address(), '', TODAY)).toEqual([
			['Runs on', 'its own server · console.sahatextile.com'],
			['This Mac', 'a copy up to 6 Dec 2026 09:31 · takes no frames'],
			['The copy', 'copy-20261206-093012-abc123 · 212 MB · 9 parts'],
			['The agents', 'send to the console on its server'],
		]);
		expect(cardRows(status({ state: 'moved-out', runsOn: 'server' }), null, '', TODAY)).toEqual([
			['Runs on', 'the Mac'],
			['This server', 'a copy up to 6 Dec 2026 09:31 · takes no frames'],
			['The agents', 'send to the console on the Mac'],
		]);
		expect(bannerWords(out)).toBe(
			'This console handed its data over on 6 Dec 2026 09:31 and takes no frames. The console on its server holds the data now.',
		);
		expect(cardNote(out)).toBe(
			'To work on this Mac again, bring in a copy from the console on its server: nothing it took meanwhile is missing.',
		);
		expect(cardNote(status())).toMatch(/^One console holds the data/);
		expect(FLEET_REASON).toMatch(/CONSOLE_FLEET_URL/);
	});

	it('words what a copy holds and whether it is of this version (D5)', () => {
		expect(holdsWords({ fleet_samples: 2_146_000, agents: 3, alerts: 214, audit: 1912, state: 1 })).toBe(
			'2,148,130 rows · 3 agents · 214 alerts · 1,912 activity lines',
		);
		expect(holdsWords({})).toBe('0 rows · 0 agents · 0 alerts · 0 activity lines');
		expect(holdsWords({ agents: 1 })).toBe('1 row · 1 agent · 0 alerts · 0 activity lines');
		expect(many(1, 'part')).toBe('1 part');
		expect(versionWords({ version: 8, here: 8 })).toBe('yes');
		expect(versionWords({ version: 7, here: 8 })).toBe(
			'no (the copy 7, this console 8): update both to the same release first',
		);
	});
});
