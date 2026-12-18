import { describe, expect, it } from 'vitest';

import {
	REQUIRED_PARTS,
	acceptedLayout,
	clock,
	moveDuring,
	watchRows,
	watchState,
	watchWords,
	acceptedByServer,
	acceptedLine,
	acceptedTitle,
	dayMonth,
	changeRows,
	checkRows,
	clause,
	dataPartsOn,
	draftNote,
	firewallRows,
	layoutStats,
	linkRows,
	list,
	memoryWords,
	movePart,
	moveProgress,
	moveRefusal,
	movesOf,
	openWarnings,
	placedOn,
	placements,
	serverCards,
	createLine,
	createSub,
	serverChips,
	movingLine,
	sizeWords,
	stepParts,
	stepWords,
	stopsOf,
	targetOff,
	understand,
} from './layout-model';

import type {
	LayoutWatch,
	LayoutFile,
	LayoutFinding,
	LayoutMoveRun,
	LayoutPlan,
	LayoutPlanAnswer,
	LayoutView,
} from '@saha-textile/release-console-contracts';

type ServerPlan = LayoutPlan['servers'][number];
const S = (name: string, parts: string[], more: Partial<ServerPlan> = {}): ServerPlan =>
	({
		name,
		region: 'blr1',
		size: 's-2vcpu-4gb',
		volume: null,
		parts,
		edge: false,
		link: false,
		leaving: false,
		forwards: [],
		services: [],
		outbound: [],
		inbound: [],
		aliases: {},
		certificate: [],
		secrets: [],
		images: [],
		env: {},
		dataVolume: null,
		...more,
	}) as ServerPlan;
const file = (servers: Record<string, string[]>, more: Partial<LayoutFile> = {}): LayoutFile =>
	({
		version: 1,
		environment: 'production',
		servers: Object.fromEntries(
			Object.entries(servers).map(([n, parts]) => [
				n,
				{ region: 'blr1', size: n.startsWith('db-2') ? 's-1vcpu-1gb' : 's-2vcpu-4gb', parts },
			]),
		),
		copies: { api: 2, shop: 2 },
		accepted: [],
		...more,
	}) as LayoutFile;
const finding = (check: string, wording: string, level: 'stop' | 'warn' = 'warn', accepted = false): LayoutFinding =>
	({
		check,
		level,
		wording,
		why: 'Containers may be stopped for running out of memory.',
		accepted: accepted ? { check, by: 'owner', date: '2026-12-07', reason: 'Why not.', warning: wording } : null,
	}) as LayoutFinding;

const LIVE = file({ 'web-1': ['shop', 'admin'], 'app-1': ['api', 'worker'], 'db-1': ['mongo', 'redis', 'search'] });
const DRAFT = file({
	'web-1': ['shop', 'admin'],
	'app-1': ['api', 'worker'],
	'db-1': ['mongo', 'redis'],
	'db-2': ['search'],
});
DRAFT.servers['db-1'] = { ...DRAFT.servers['db-1'], volume: 100 } as LayoutFile['servers'][string];
const PLAN = (findings: LayoutFinding[] = [], notes: string[] = []): LayoutPlan =>
	({
		environment: 'production',
		source: 'file',
		multi: true,
		servers: [
			S('web-1', ['shop', 'admin'], {
				edge: true,
				link: true,
				outbound: [{ part: 'api', server: 'app-1', port: 4000, names: [] }],
			}),
			S('app-1', ['api', 'worker'], {
				edge: true,
				link: true,
				outbound: [
					{ part: 'mongo', server: 'db-1', port: 27017, names: [] },
					{ part: 'redis', server: 'db-1', port: 6379, names: [] },
					{ part: 'search', server: 'db-2', port: 7700, names: [] },
				],
			}),
			S('db-1', ['mongo', 'redis'], { link: true }),
			S('db-2', ['search'], { link: true, inbound: [{ part: 'search', port: 7700, from: ['app-1'] }] }),
		],
		waves: [],
		changes: [
			{ kind: 'new-server', words: 'db-2 is new: search.' },
			{ kind: 'data-move', words: 'search moves db-1 → db-2 (its own move job, before the deploy).' },
			{ kind: 'link', words: 'app-1 reaches search on db-2 as search.production.internal (port 7700, TLS).' },
			{ kind: 'copies', words: 'api: 2 → 1 copies.' },
		],
		dns: [],
		findings,
		notes,
		verdict: 'go',
		searchKeyUid: null,
		moving: null,
	}) as LayoutPlan;
const answer = (over: Partial<LayoutPlanAnswer> = {}): LayoutPlanAnswer => ({
	environment: 'production',
	source: 'file',
	committed: DRAFT,
	layout: DRAFT,
	problems: [],
	previous: LIVE,
	plan: PLAN(),
	firewall: [],
	text: '',
	...over,
});
const run = (over: Partial<LayoutMoveRun> = {}): LayoutMoveRun => ({
	id: 9,
	url: 'u',
	action: 'move',
	part: 'redis',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T02:14:00Z',
	waiting: false,
	from: null,
	to: null,
	steps: ['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'].map((key, i) => ({
		key: key as LayoutMoveRun['steps'][number]['key'],
		state: i < 2 ? 'done' : i === 2 ? 'now' : 'todo',
		words: '',
		at: null,
	})),
	failure: null,
	putBack: null,
	...over,
});
const view = (over: Partial<LayoutView> = {}): LayoutView => ({
	environment: 'production',
	label: 'Production',
	target: 'production',
	branch: 'main',
	live: { release: 'production-20261202-091200-4b1c9e2a', at: '2026-12-02T09:12:00Z' },
	plan: answer(),
	servers: [
		{ name: 'web-1', droplet: true, privateIp: '10.0.0.11', cpu: 22, ram: 41, diskFreeGb: 40, running: [] },
		{ name: 'app-1', droplet: true, privateIp: null, cpu: 31, ram: null, diskFreeGb: null, running: [] },
		{ name: 'db-2', droplet: true, privateIp: '10.0.0.22', cpu: null, ram: null, diskFreeGb: 18, running: [] },
	],
	dataGb: { search: 1.1 },
	versions: {},
	moves: [],
	kept: [],
	scheduled: [],
	quiet: null,
	shop: null,
	saved: null,
	watch: null,
	...over,
});

describe('Run › Layout’s words and figures', () => {
	it('lists, clauses, memory and placements', () => {
		expect([list([]), list(['a']), list(['a', 'b']), list(['a', 'b', 'c'])]).toEqual([
			'',
			'a',
			'a and b',
			'a, b and c',
		]);
		expect(clause('Containers may be stopped.')).toBe('containers may be stopped');
		expect([memoryWords('s-2vcpu-4gb'), memoryWords('s-1vcpu-512mb-10gb'), memoryWords('c-2')]).toEqual([
			'4 GB',
			'512 MB',
			null,
		]);
		expect(placements(null).size).toBe(0);
		expect(placements(file({ a: ['shop'], b: ['shop'] })).get('shop')).toBe('a');
		expect(REQUIRED_PARTS).toHaveLength(7);
	});

	it('moves a part in the draft, letting an emptied server leave', () => {
		const moved = movePart(DRAFT, 'search', 'db-1', 'db-2');
		expect(moved.servers['db-1']?.parts).toEqual(['mongo', 'redis', 'search']);
		expect(moved.servers['db-2']).toBeUndefined();
		expect(movesOf(DRAFT, LIVE)).toEqual([{ part: 'search', from: 'db-1', to: 'db-2' }]);
		expect(movesOf(DRAFT, null)).toEqual([]);
	});

	it('holds the shop, admin, API and worker on several servers (R3-E d), keeping each server’s own keys', () => {
		const spread = file({ 'web-1': ['shop', 'admin'], 'web-2': ['shop'], 'app-1': ['api', 'worker'] });
		spread.servers['web-2'] = { ...spread.servers['web-2'], neverLeads: true } as LayoutFile['servers'][string];
		expect(placedOn(spread).get('shop')).toEqual(['web-1', 'web-2']);
		expect(placedOn(null).size).toBe(0);
		// Dragged from web-2 to app-1: web-1 keeps its copies, web-2 leaves the layout once it is empty.
		const moved = movePart(spread, 'shop', 'app-1', 'web-2');
		expect(moved.servers['web-1']?.parts).toEqual(['shop', 'admin']);
		expect(moved.servers['app-1']?.parts).toEqual(['api', 'worker', 'shop']);
		expect(moved.servers['web-2']).toBeUndefined();
		// Onto a server that already runs it: it only leaves the one it came from; every key a server has stays.
		const merged = movePart(spread, 'shop', 'web-1', 'web-2');
		expect(merged.servers['web-1']?.parts).toEqual(['shop', 'admin']);
		const kept = movePart(spread, 'admin', 'web-2', 'web-1');
		expect(kept.servers['web-2']).toMatchObject({ parts: ['shop', 'admin'], neverLeads: true });
		// One more server for the shop is no move; leaving one server for another is.
		const one = file({ 'web-1': ['shop', 'admin'], 'app-1': ['api', 'worker'] });
		expect(movesOf(spread, one)).toEqual([]);
		expect(movesOf(one, spread)).toEqual([]);
		const shifted = file({ 'web-1': ['shop', 'admin'], 'web-3': ['shop'], 'app-1': ['api', 'worker'] });
		expect(movesOf(shifted, spread)).toEqual([{ part: 'shop', from: 'web-2', to: 'web-3' }]);
		const a = answer({ layout: shifted, previous: spread, plan: null });
		expect(serverChips('web-3', a).map((c) => [c.text, c.kind])).toEqual([['shop ×2', 'moving']]);
		expect(serverChips('web-1', a).map((c) => [c.text, c.kind])).toEqual([
			['shop ×2', 'part'],
			['admin', 'part'],
		]);
		expect(serverChips('web-2', a).map((c) => [c.text, c.kind])).toEqual([['shop → web-3', 'away']]);
		expect(serverChips('web-2', answer({ layout: spread, previous: one, plan: null })).map((c) => c.kind)).toEqual([
			'part',
		]);
		const stats = layoutStats(answer({ layout: spread, previous: one, plan: PLAN() }));
		expect(stats.find((x) => x.label === 'Parts placed')?.sub).toBe('shop on 2 servers');
	});

	it('draws each server card’s chips: parts with copies, moves both ways, then what the plan adds', () => {
		const a = answer();
		expect(serverChips('web-1', a).map((c) => [c.text, c.kind])).toEqual([
			['shop ×2', 'part'],
			['admin', 'part'],
			['edge', 'plan'],
			['link', 'plan'],
		]);
		expect(serverChips('db-1', a).map((c) => [c.text, c.kind])).toEqual([
			['mongo', 'part'],
			['redis', 'part'],
			['search → db-2', 'away'],
			['link', 'plan'],
		]);
		expect(serverChips('db-2', a).map((c) => c.kind)).toEqual(['moving', 'plan']);
		// A layout file without copies runs two of each; one copy shows no count.
		const bare = { ...DRAFT, copies: undefined } as unknown as LayoutFile;
		expect(serverChips('app-1', answer({ layout: bare, plan: null }))[0]?.text).toBe('api ×2');
		const one = { ...DRAFT, copies: { api: 1 } };
		expect(serverChips('app-1', answer({ layout: one }))[0]?.text).toBe('api');
		expect(serverChips('web-1', answer({ layout: null, previous: null })).map((c) => c.kind)).toEqual([
			'plan',
			'plan',
		]);
	});

	it('marks the server a warning names, its memory, its address and that it is new', () => {
		const memory = finding('server-memory', 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.');
		const v = view();
		const cards = serverCards(v, answer({ plan: PLAN([memory]) }));
		const db2 = cards.find((c) => c.name === 'db-2');
		expect(db2?.tags).toEqual([
			{ t: 'blr1', tone: 'm' },
			{ t: '1 GB', tone: 'a' },
			{ t: '10.0.0.22', tone: 'm' },
			{ t: 'new', tone: 'v' },
		]);
		expect(db2).toMatchObject({ hot: true, isNew: true, canMove: false, summary: '1 GB' });
		const db1 = cards.find((c) => c.name === 'db-1');
		expect(db1).toMatchObject({ hot: false, canMove: true, facts: null, summary: '4 GB · 100 GB volume' });
		expect(cards.find((c) => c.name === 'app-1')?.summary).toBe('4 GB · CPU 31% · RAM 0%');
		// A warning accepted in writing keeps its server amber (B-D1): its chip takes the "new" chip's place, saying on
		// hover which warning and when; a size without memory shows the size.
		const odd = { ...DRAFT, servers: { 'x-1': { region: 'blr1', size: 'c-2', parts: ['shop' as const] } } };
		const accepted = finding('server-memory', 'x-1 has 2 GB.', 'warn', true);
		const x1 = serverCards(v, answer({ layout: odd, previous: null, plan: PLAN([accepted]) }))[0];
		expect(x1).toMatchObject({
			hot: true,
			isNew: true,
			summary: 'c-2',
			tags: [
				{ t: 'blr1', tone: 'm' },
				{ t: 'accepted warning', tone: 'a', title: 'x-1 has 2 GB · accepted 7 Dec' },
			],
		});
		expect(x1?.accepted.map((a) => a.reason)).toEqual(['Why not.']);
		expect(serverCards(v, answer({ layout: null, plan: null }))).toEqual([]);
	});

	it('offers Create this server for a server of the branch’s layout with no droplet (layout-server brief L2, P3)', () => {
		const facts = (name: string, droplet: boolean) => ({
			name,
			droplet,
			privateIp: null,
			cpu: null,
			ram: null,
			diskFreeGb: null,
			running: [],
		});
		const v = view({ servers: [facts('db-1', false), facts('db-2', false), facts('web-1', true)] });
		const cards = serverCards(v, answer());
		const db2 = cards.find((c) => c.name === 'db-2');
		expect(db2?.create).toEqual({ region: 'BLR1', size: 's-1vcpu-1gb', volume: null });
		expect(db2?.tags.map((t) => `${t.t}:${t.tone}`)).toEqual(['blr1:m', '1 GB:m', 'no droplet:a', 'new:v']);
		expect(db2?.summary).toBe('no droplet yet · 1 GB');
		expect(cards.find((c) => c.name === 'db-1')?.create).toEqual({
			region: 'BLR1',
			size: 's-2vcpu-4gb',
			volume: 100,
		});
		// A droplet answers, or the console has no word on it: no Create.
		expect(cards.find((c) => c.name === 'web-1')?.create).toBeNull();
		expect(cards.find((c) => c.name === 'app-1')?.create).toBeNull();
		// Only in the draft, not the branch's file: Create would refuse it, so none is offered.
		const unsaved = serverCards(view({ plan: answer({ committed: null }), servers: v.servers }), answer());
		expect(unsaved.find((c) => c.name === 'db-2')?.create).toBeNull();
		// No layout file on the branch: `committed` is today's arrangement, which Create would refuse (A4 audit).
		const today = serverCards(view({ plan: answer({ source: 'default' }), servers: v.servers }), answer());
		expect(today.map((c) => c.create)).toEqual([null, null, null, null]);
		expect(createLine({ region: 'BLR1', size: 's-1vcpu-2gb', volume: 20 })).toBe(
			'No droplet yet. Create this server makes it from the layout: BLR1, s-1vcpu-2gb, its 20 GB volume, its keys and its first-boot file. Its figures start once its agent sends.',
		);
		expect(createLine({ region: 'BLR1', size: 's-1vcpu-1gb', volume: null })).toBe(
			'No droplet yet. Create this server makes it from the layout: BLR1, s-1vcpu-1gb, its keys and its first-boot file. Its figures start once its agent sends.',
		);
		expect(createSub({ region: 'BLR1', size: 's-1vcpu-2gb', volume: 20 })).toBe(
			'from the layout · BLR1 · s-1vcpu-2gb · 20 GB volume',
		);
		expect(createSub({ region: 'BLR1', size: 's-1vcpu-1gb', volume: null })).toBe(
			'from the layout · BLR1 · s-1vcpu-1gb',
		);
	});

	it('counts servers, parts, moves and checks', () => {
		expect(layoutStats(answer()).map((s) => `${s.value} ${s.sub}`)).toEqual([
			'4 3 live · 1 new',
			'7 of 7 each on one server',
			'1 search → db-2',
			'all met nothing to accept',
		]);
		const twice = finding('part-twice', 'shop is placed on web-1 and app-1.', 'stop');
		const stops = layoutStats(answer({ plan: PLAN([twice, { ...twice, wording: 'x' }]) }));
		expect([stops[1]?.sub, stops[3]?.value, stops[3]?.tone]).toEqual(['a part is on two servers', '2 stops', 'r']);
		expect(layoutStats(answer({ plan: PLAN([twice]) }))[3]?.value).toBe('1 stop');
		const warn = finding('copies-one', 'One copy of the API instead of two.');
		expect(layoutStats(answer({ plan: PLAN([warn, { ...warn, wording: 'y' }]) }))[3]?.value).toBe('2 warnings');
		expect(layoutStats(answer({ plan: PLAN([warn]) }))[3]).toMatchObject({ value: '1 warning', tone: 'a' });
		expect(
			layoutStats(answer({ plan: PLAN([{ ...warn, accepted: finding('x', 'y', 'warn', true).accepted }]) }))[3]
				?.sub,
		).toBe('1 accepted in writing');
		// The tools environment counts only what it places; nothing placed and no plan: zeros.
		const tools = layoutStats(
			answer({ environment: 'tools', layout: file({ 'tools-1': ['portal'] }), previous: null, plan: null }),
		);
		expect(tools.map((s) => s.value)).toEqual(['1', '1 of 1', '0', 'all met']);
		expect(layoutStats(answer({ layout: null }))[0]?.value).toBe('0');
	});

	it('says what the draft started from', () => {
		expect(draftNote(view())).toBe(
			'draft from the live release production-20261202-091200-4b1c9e2a · names only go to git; addresses stay in Infisical',
		);
		expect(draftNote(view({ live: null, plan: answer({ source: 'default' }) }))).toMatch(
			/^draft from today's arrangement: no layout file on main yet/,
		);
		// B-D1: a saved file with no live release yet says when it was saved; C-D1: a move under way, what moves.
		expect(draftNote(view({ live: null }))).toBe(
			'layouts/production.yaml · names only go to git; addresses stay in Infisical',
		);
		expect(draftNote(view({ live: null, saved: '2026-12-07T05:00:00Z' }))).toBe(
			'layouts/production.yaml · saved 7 Dec · names only go to git; addresses stay in Infisical',
		);
		expect(draftNote(view({ moves: [run({ from: 'db-1', to: 'db-2' })] }))).toBe(
			'layouts/production.yaml · redis moves to db-2 in this release',
		);
	});

	it('lists the checks met, those not checked, then the warnings and stops', () => {
		const warn = finding('server-memory', 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.');
		const stop = finding('acceptance-ended', 'The accepted warning no longer applies.', 'stop');
		const rows = checkRows(answer({ plan: PLAN([stop, warn]) }), view());
		expect(rows.map((r) => [r.what, r.result])).toEqual([
			['No part placed twice', '✓ met'],
			['db-2 has its /servers folder in Infisical', '✓ met'],
			['Every server answers', '✓ met'],
			['All servers in one region (blr1)', '✓ met'],
			['db-2 has room for search', '✓ met'],
			['db-2 has 1 GB; its parts used 1.1 GB at peak last week', '! warns'],
			['The accepted warning no longer applies', '✗ stops'],
		]);
		expect(rows[4]?.why).toBe('18 GB free; 1.5 × 1.1 GB needed');
		expect(rows[5]?.why).toBe('containers may be stopped for running out of memory');
		const notes = [
			"Not checked: the servers' /servers folders and whether they answer.",
			"Not checked: the servers' memory against last week's peaks (no figures yet).",
		];
		const unchecked = checkRows(answer({ previous: null, plan: PLAN([], notes) }));
		expect(unchecked.map((r) => r.what)).toEqual([
			'No part placed twice',
			'All servers in one region (blr1)',
			"The servers' /servers folders and whether they answer.",
			"The servers' memory against last week's peaks (no figures yet).",
		]);
		// Every server in the live layout, several new ones, other regions, a full disk, and an accepted warning.
		const regions = {
			...DRAFT,
			servers: { ...DRAFT.servers, 'db-2': { region: 'sgp1', size: 's-1vcpu-1gb', parts: ['search' as const] } },
		};
		const accepted = finding('copies-one', 'One copy of the API instead of two.', 'warn', true);
		const more = checkRows(
			answer({
				layout: regions,
				previous: file({ 'web-1': ['shop'] }),
				plan: PLAN([accepted, finding('part-twice', 'x', 'stop')]),
			}),
			view({ servers: [], dataGb: {} }),
		);
		expect(more.map((r) => r.what)).toEqual([
			'app-1, db-1 and db-2 have their /servers folder in Infisical',
			'Every server answers',
			'The API with its data and shop',
			"Every server holds its parts' peaks",
			'One copy of the API instead of two',
			'x',
		]);
		expect(more[4]).toMatchObject({ result: '✓ accepted', tone: 'g' });
		expect(
			checkRows(
				answer({ previous: LIVE }),
				view({ servers: [{ ...view().servers[2], diskFreeGb: 1 } as never] }),
			).map((r) => r.what),
		).not.toContain('db-2 has room for search');
		expect(checkRows(answer({ layout: LIVE }), view()).map((r) => r.what)).toContain(
			'Every server has its /servers folder in Infisical',
		);
		const missing = checkRows(
			answer({
				plan: PLAN([
					finding('server-folder', 'db-2 has no folder.', 'stop'),
					finding('server-unreachable', 'db-1 cannot be reached.', 'stop'),
					finding('move-disk', 'no room', 'stop'),
					finding('api-db-same-region', 'r'),
					finding('server-memory', 'm'),
				]),
			}),
			view(),
		);
		expect(missing.filter((r) => r.result === '✓ met').map((r) => r.what)).toEqual(['No part placed twice']);
		// A moved app part needs no room check.
		const appMove = file({
			'web-1': ['admin'],
			'app-1': ['api', 'worker', 'shop'],
			'db-1': ['mongo', 'redis', 'search'],
		});
		expect(checkRows(answer({ layout: appMove }), view()).some((r) => r.what.includes('room'))).toBe(false);
		expect(checkRows(answer({ plan: null }))).toEqual([]);
		expect(checkRows(answer({ layout: null }))[0]?.what).toBe('No part placed twice');
	});

	it('says what this release changes: each move and what follows, then the plan’s other changes', () => {
		expect(changeRows(answer())).toEqual([
			'search moves db-1 → db-2: a fresh index built from the database, no downtime; search reads “degraded” until it is ready.',
			'app-1: MEILISEARCH_HOST stays search.production.internal; the name now points at db-2.',
			'Firewall db-2: 7700 open to app-1 only.',
			'Certificate issued for search.production.internal on db-2 (internal authority, 90 days).',
			'api: 2 → 1 copies.',
		]);
		// An app part's move, and a new server that holds more than the moved part.
		const shop = file({
			'web-1': ['admin'],
			'app-1': ['api', 'worker'],
			'db-1': ['mongo', 'redis', 'search'],
			'db-2': ['shop', 'portal'],
		});
		const plan = PLAN();
		plan.servers = [
			S('app-1', ['api'], { outbound: [{ part: 'shop', server: 'db-2', port: 4200, names: [] }] }),
			S('db-2', ['shop'], { inbound: [{ part: 'shop', port: 4200, from: ['app-1'] }] }),
		];
		expect(changeRows(answer({ layout: shop, plan }))).toEqual([
			'shop moves web-1 → db-2: it starts on db-2, then stops on web-1.',
			'app-1: shop.production.internal now points at db-2.',
			'Firewall db-2: 4200 open to app-1 only.',
			'db-2 is new: search.',
			'api: 2 → 1 copies.',
		]);
		expect(changeRows(answer({ previous: null }))).toHaveLength(4);
		expect(changeRows(answer({ plan: null }))).toEqual([]);
		expect(changeRows(answer({ plan: { ...PLAN(), servers: [], changes: [] } }))).toHaveLength(1);
		expect(changeRows(answer({ layout: null }))).toEqual(['db-2 is new: search.', 'api: 2 → 1 copies.']);
	});

	it('lists the links between servers and each Cloud Firewall', () => {
		expect(linkRows(PLAN())).toEqual([
			{
				from: 'web-1',
				reaches: 'api on app-1',
				as: 'api.production.internal',
				port: '4000',
				firewall: 'app-1 lets in web-1',
			},
			{
				from: 'app-1',
				reaches: 'mongo, redis on db-1',
				as: 'mongo · redis .production.internal',
				port: '27017 · 6379',
				firewall: 'db-1 lets in app-1',
			},
			{
				from: 'app-1',
				reaches: 'search on db-2',
				as: 'search.production.internal',
				port: '7700',
				firewall: 'db-2 lets in app-1',
			},
		]);
		expect(linkRows(null)).toEqual([]);
		expect(
			firewallRows([
				{
					server: 'web-1',
					name: 'n',
					tag: 't',
					inbound: [
						{ port: 443, from: { cloudflare: true } },
						{ port: 4200, from: { servers: ['app-1'], tags: [] } },
						{ port: 8080, from: { servers: ['app-1'], tags: [] } },
					],
				},
				{ server: 'db-1', name: 'n', tag: 't', inbound: [] },
			]),
		).toEqual([
			{ server: 'web-1', ports: '443 · 4200 · 8080', from: 'Cloudflare only · app-1' },
			{ server: 'db-1', ports: 'none', from: 'nobody' },
		]);
	});

	it('writes the sheet’s acceptances into the layout Save sends, after those the file holds (D4)', () => {
		const w = finding('server-memory', 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.');
		const held = {
			check: 'copies-one',
			by: 'owner',
			date: '2026-12-01',
			reason: 'R.',
			warning: 'One copy.',
		} as const;
		expect(
			acceptedLayout({ ...DRAFT, accepted: [held] }, [{ finding: w, reason: 'Two days.' }], '2026-12-12'),
		).toEqual({
			...DRAFT,
			accepted: [
				held,
				{ check: 'server-memory', by: 'owner', date: '2026-12-12', reason: 'Two days.', warning: w.wording },
			],
		});
		const bare = { ...DRAFT, accepted: undefined } as unknown as LayoutFile;
		expect(acceptedLayout(bare, [], '2026-12-12').accepted).toEqual([]);
	});

	it('finds the open warnings and the stops, and words the acceptance tick', () => {
		const warn = finding('server-memory', 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.');
		const done = finding('copies-one', 'One copy.', 'warn', true);
		const stop = finding('part-twice', 'x', 'stop');
		const a = answer({ plan: PLAN([warn, done, stop]) });
		expect(openWarnings(a)).toEqual([warn]);
		expect(stopsOf(a)).toEqual([stop]);
		expect([openWarnings(null), stopsOf(answer({ plan: null }))]).toEqual([[], []]);
		expect(understand(warn, DRAFT)).toBe('I understand search may be stopped for memory, and I accept this.');
		expect(understand(finding('server-memory', 'nowhere-9 has 1 GB.'), DRAFT)).toBe(
			'I understand its parts may be stopped for memory, and I accept this.',
		);
		for (const check of [
			'api-db-same-region',
			'shop-api-same-region',
			'console-with-shop',
			'copies-one',
			'data-volume',
		])
			expect(understand(finding(check, 'w'), null)).toMatch(/^I understand .+, and I accept this\.$/);
		expect(understand(finding('acceptance-ended', 'w'), DRAFT)).toBe(
			'I understand the layout works, but worse than recommended, and I accept this.',
		);
	});

	it('words each step of a move before its log says, and splits a step for the phone', () => {
		const words = (part: string) =>
			(['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'] as const).map((k) =>
				stepWords(k, part, 'db-1', 'db-2', 'production'),
			);
		expect(words('redis')).toEqual([
			'Check: db-2 answers · room for 1.5 × the data · the same version',
			'Back up: the nightly backup of db-1, now',
			'Copy: db-2 follows db-1',
			'Verify: the same keys on both',
			'Switch: jobs pause, db-2 takes over, jobs resume',
			'Watch 30 minutes',
			'Keep the old copy on db-1 for 7 days',
		]);
		expect(words('mongo').slice(2, 5)).toEqual([
			'Copy: a second member on db-2 copies everything live',
			'Verify: the same documents and indexes on both',
			'Switch: mongo.production.internal points at db-2',
		]);
		expect(words('search').slice(2, 4)).toEqual([
			'Copy: nothing to copy; the index is built from the database',
			'Verify: search answers on the new server',
		]);
		expect(stepParts('Back up: db-1')).toEqual({ name: 'Back up', detail: 'db-1' });
		expect(stepParts('Watch 30 minutes')).toEqual({ name: 'Watch', detail: '30 minutes' });
		expect(stepParts('Keep the old copy on db-1 for 7 days')).toEqual({
			name: 'Keep',
			detail: 'the old copy on db-1 for 7 days',
		});
		expect(stepParts('Something')).toEqual({ name: 'Something', detail: '' });
	});

	it('follows the move under way', () => {
		expect(moveProgress(view())).toBeNull();
		expect(moveProgress(view({ moves: [run({ status: 'completed' }), run({ action: 'undo-move' })] }))).toBeNull();
		const m = moveProgress(view({ moves: [run()] }));
		expect(m).toMatchObject({ part: 'redis', from: 'db-1', to: 'db-1', at: 2, safe: true, percent: 36 });
		const named = moveProgress(view({ moves: [run({ from: 'cache-1', to: 'db-9' })] }));
		expect([named?.from, named?.to]).toEqual(['cache-1', 'db-9']);
		const waiting = run();
		waiting.steps = waiting.steps.map((s) => ({ ...s, state: 'todo' }));
		expect(
			moveProgress(view({ moves: [waiting], plan: answer({ previous: null, committed: null }) })),
		).toMatchObject({
			at: 0,
			from: '',
			to: '',
		});
		const switched = run();
		switched.steps = switched.steps.map((s, i) => ({ ...s, state: i < 4 ? 'done' : i === 4 ? 'failed' : 'todo' }));
		expect(moveProgress(view({ moves: [switched] }))).toMatchObject({ at: 4, safe: false });
		// A newer move run waiting behind the one whose job runs never hides it (review R6 A6).
		const behind = run({ id: 12, part: 'search', status: 'queued' });
		expect(moveProgress(view({ moves: [behind, run()] }))?.run.id).toBe(9);
		expect(moveProgress(view({ moves: [behind, run({ status: 'waiting' })] }))?.run.id).toBe(12);
	});

	it('offers Move… only where it can run, in move-part.sh’s words', () => {
		expect(dataPartsOn('db-1', answer())).toEqual(['mongo', 'redis', 'search']);
		expect(dataPartsOn('db-2', answer({ previous: null }))).toEqual(['search']);
		expect(dataPartsOn('nowhere', answer({ previous: null, layout: null }))).toEqual([]);
		expect(moveRefusal(view({ live: null }), 'search', 'db-2')).toMatch(/^No live release records its layout yet/);
		expect(moveRefusal(view({ plan: answer({ previous: null }) }), 'search', 'db-2')).toMatch(/^No live release/);
		expect(moveRefusal(view({ plan: answer({ previous: file({ one: ['mongo'] }) }) }), 'search', 'db-2')).toMatch(
			/^Everything still runs on one server/,
		);
		expect(moveRefusal(view(), 'search', 'app-1')).toBe(
			"main's layout puts search on db-2: save the layout with search on app-1 and merge it first.",
		);
		expect(moveRefusal(view({ plan: answer({ committed: null }) }), 'search', 'db-2')).toMatch(
			/puts search on no server/,
		);
		expect(moveRefusal(view(), 'search', 'db-2')).toBeNull();
	});

	it('greys a Move… target without room or on another version, with the reason (brief #10)', () => {
		const facts = (diskFreeGb: number | null, running: { part: 'search' | 'redis'; version: string }[] = []) => ({
			name: 'db-2',
			droplet: true,
			privateIp: null,
			cpu: null,
			ram: null,
			diskFreeGb,
			running,
		});
		expect(targetOff(facts(1), 'search', 1.14, 'meilisearch v1.16.0')).toBe('no room for 1.5 × 1.1 GB');
		expect(
			targetOff(
				facts(18, [{ part: 'search', version: 'meilisearch v1.15.2' }]),
				'search',
				1.1,
				'meilisearch v1.16.0',
			),
		).toBe('runs meilisearch v1.15.2, this branch meilisearch v1.16.0');
		// The same version, another part on another version, no figures, or no version known: it can be chosen.
		expect(
			targetOff(
				facts(18, [{ part: 'search', version: 'meilisearch v1.16.0' }]),
				'search',
				1.1,
				'meilisearch v1.16.0',
			),
		).toBeNull();
		expect(
			targetOff(facts(18, [{ part: 'redis', version: 'redis 8.8.4' }]), 'search', 1.1, 'meilisearch v1.16.0'),
		).toBeNull();
		expect(targetOff(undefined, 'search', undefined, 'meilisearch v1.16.0')).toBeNull();
		expect(
			targetOff(facts(null, [{ part: 'search', version: 'meilisearch v1.15.2' }]), 'search', 1.1, undefined),
		).toBeNull();
	});

	it('words a data part’s size and the line under a move (D6, D7, P3)', () => {
		expect([sizeWords(1.14), sizeWords(0.0566), sizeWords(12)]).toEqual(['1.1 GB', '58 MB', '12 GB']);
		const during = 'Background jobs run until the switch';
		expect(movingLine({ shop: true, checkout: true }, during)).toEqual({
			text: 'Shop up · checkout up · background jobs run until the switch',
			down: false,
		});
		// U9: with the shop down, "Shop down" alone.
		expect(movingLine({ shop: false, checkout: true }, during, true)).toEqual({
			text: 'Shop down · safe until step 5',
			down: true,
		});
		expect(movingLine({ shop: false, checkout: false }, during).text).toBe(
			'Shop down · background jobs run until the switch',
		);
		expect(movingLine({ shop: true, checkout: false }, during, true).text).toBe(
			'Shop up · checkout down · safe until step 5',
		);
		expect(movingLine({ shop: true, checkout: true }, during, false).text).toBe('Shop up · checkout up');
		expect(movingLine(null, during, true)).toEqual({ text: `${during} · safe until step 5`, down: false });
		expect(movingLine(null, during)).toEqual({ text: during, down: false });
	});
});

describe('Accepted warnings from the saved layout (round-7 brief part B)', () => {
	const VOL = 'mongo, redis and search on saha-textile-staging would sit on a server with no attached volume.';
	const staging = file({ 'saha-textile-staging': ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'] });
	const withFindings = (findings: LayoutFinding[], layout: LayoutFile | null = staging): LayoutView =>
		view({ plan: answer({ committed: layout, layout, previous: null, plan: PLAN(findings) }) });

	it('reads each server’s accepted warnings, with how each ends and its words now (B-D1, B-D2, B-D3)', () => {
		const f = finding('data-volume', VOL, 'warn', true);
		(f.accepted as NonNullable<LayoutFinding['accepted']>).reason =
			'Staging keeps its data on the droplet until launch.';
		const by = acceptedByServer(withFindings([f, finding('copies-one', 'One copy of the API instead of two.')]));
		expect([...by.keys()]).toEqual(['saha-textile-staging']);
		const [a] = by.get('saha-textile-staging') ?? [];
		expect(a).toEqual({
			check: 'data-volume',
			warning: VOL,
			date: '2026-12-07',
			reason: 'Staging keeps its data on the droplet until launch.',
			by: 'owner',
			ends: 'on its own, once a volume is attached',
			parts: ['mongo', 'redis', 'search'],
			what: 'mongo, redis and search with no attached volume',
			server: 'saha-textile-staging',
		});
		expect(acceptedTitle(a as never)).toBe('mongo, redis and search with no attached volume · accepted 7 Dec');
		expect(acceptedLine(a as never)).toBe(
			'Accepted in writing on 7 Dec: mongo, redis and search sit on the server’s own disk, with no attached volume. Reason: “Staging keeps its data on the droplet until launch.” It ends on its own once a volume is attached.',
		);
		expect(dayMonth('2026-01-31')).toBe('31 Jan');
	});

	it('shows nothing without a view, a layout, or an acceptance (the badge goes when the warning no longer applies)', () => {
		expect(acceptedByServer(null).size).toBe(0);
		expect(acceptedByServer(withFindings([finding('data-volume', VOL, 'warn', true)], null)).size).toBe(0);
		expect(acceptedByServer(withFindings([finding('data-volume', VOL)])).size).toBe(0);
		expect(acceptedByServer(view({ plan: answer({ plan: null }) })).size).toBe(0);
	});
});

describe('the move’s 30-minute watch on the card (round-7 brief part C)', () => {
	const S = Date.parse('2026-12-07T05:06:00Z');
	const steps = (
		watch: 'todo' | 'now' | 'failed',
		sw: 'done' | 'now' = 'done',
		at: string | null = '2026-12-07T05:06:00Z',
	) =>
		run().steps.map((s, i) => ({
			...s,
			state: i < 4 ? ('done' as const) : i === 4 ? sw : i === 5 ? watch : ('todo' as const),
			at: i === 4 ? '2026-12-07T05:05:30Z' : i === 5 ? at : null,
		}));
	const progress = (over: Partial<LayoutMoveRun> = {}, w: LayoutView['watch'] = null) =>
		moveProgress(view({ moves: [run({ from: 'db-1', to: 'db-2', ...over })], watch: w })) as NonNullable<
			ReturnType<typeof moveProgress>
		>;
	const WATCH: LayoutWatch = {
		runId: 9,
		since: '2026-12-07T05:06:00Z',
		done: 12,
		left: 18,
		lines: [
			{
				key: 'errors' as const,
				name: 'Errors (5xx)',
				since: '0.04%',
				before: '0.05%',
				verdict: 'same' as const,
				hover: null,
				few: false,
			},
			{
				key: 'failures' as const,
				name: 'Job failures',
				since: '7 of 88',
				before: '1 of 210 per half hour',
				verdict: 'worse' as const,
				hover: null,
				few: false,
			},
			{
				key: 'waiting' as const,
				name: 'Jobs waiting',
				since: '41',
				before: '4 on average',
				verdict: 'higher' as const,
				hover: null,
				few: false,
			},
		],
		readAt: '2026-12-07T05:19:00Z',
		worse: null,
		putBackAt: null,
	};

	it('draws the four lines with their chips, and the kit’s “—” before the first minute (C-D1)', () => {
		expect(watchRows(null).map((r) => [r.name, r.since, r.before, r.chip.t, r.chip.tone])).toEqual([
			['Errors (5xx)', '—', '—', '—', 'm'],
			['Slow queries (over 100 ms)', '—', '—', '—', 'm'],
			['Job failures', '—', '—', '—', 'm'],
			['Jobs waiting', '—', '—', '—', 'm'],
		]);
		// Job failures say on hover which queues they count (none before the first minute).
		expect(watchRows(null)[2]?.hover).toBeNull();
		expect(
			watchRows({
				...WATCH,
				lines: [{ ...(WATCH.lines[1] as LayoutWatch['lines'][number]), hover: 'Counted from media.' }],
			})[2]?.hover,
		).toBe('Counted from media.');
		expect(watchRows(WATCH).map((r) => r.chip)).toEqual([
			{ t: 'same', tone: 'g' },
			{ t: '—', tone: 'm' },
			{ t: 'worse', tone: 'r' },
			{ t: 'higher', tone: 'a' },
		]);
		// Too few requests since the switch (owner, review R6 A5): the figures stay, the chip says so.
		const few = watchRows({
			...WATCH,
			lines: [
				{
					...(WATCH.lines[0] as LayoutWatch['lines'][number]),
					since: '7.50%',
					verdict: 'none',
					few: true,
					hover: 'Too few to judge: 40 requests since the switch, at least 200 needed.',
				},
			],
		})[0];
		expect(few).toEqual({
			name: 'Errors (5xx)',
			since: '7.50%',
			before: '0.05%',
			chip: { t: 'too few to judge', tone: 'm' },
			hover: 'Too few to judge: 40 requests since the switch, at least 200 needed.',
		});
	});

	it('counts the watch’s minutes from step 6’s start, and holds a put back’s verdict (C-D1, C-D2)', () => {
		const m = progress({ steps: steps('now') });
		expect(watchState(m, null, S + 12 * 60_000 + 5_000)).toEqual({
			worse: null,
			done: 12,
			left: 18,
			putBackAt: null,
		});
		// Past the half hour it never says less than nothing left; a step with no start time counts from now.
		expect(watchState(m, null, S + 45 * 60_000)?.left).toBe(0);
		expect(watchState(progress({ steps: steps('now', 'done', null) }), null, S)?.done).toBe(0);
		// Another run's watch is not this one's; outside step 6 there is none.
		expect(watchState(m, { ...WATCH, runId: 1, worse: 'x up' }, S)?.worse).toBeNull();
		expect(watchState(progress({ steps: steps('todo', 'now') }), null, S)).toBeNull();
		const worse = { ...WATCH, worse: 'job failures up', putBackAt: '2026-12-07T05:19:00Z' };
		const back = progress({ steps: steps('failed') }, worse);
		expect(back.at).toBe(5);
		expect(watchState(back, worse, S)).toEqual({
			worse: 'job failures up',
			done: 12,
			left: 18,
			putBackAt: '2026-12-07T05:19:00Z',
		});
	});

	it('words the card and the phone, and what the part does now (C-D1, C-D2, C-P1, A6)', () => {
		const m = progress({ steps: steps('now') });
		const w = { worse: null, done: 12, left: 18, putBackAt: null };
		expect(watchWords(m, w, false)).toBe(
			'Watching the shop since the switch, against the hour before it. Clearly worse on any line, and the console puts redis back on its own.',
		);
		expect(watchWords(m, w, true)).toBe('Clearly worse on any line, and the console puts redis back on its own.');
		const bad = { ...w, worse: 'job failures up', putBackAt: '2026-12-07T05:19:00Z' };
		expect(watchWords(m, bad, false)).toBe(
			'The watch found job failures up: the console puts redis back on db-1 on its own (Undo move), as the move promised.',
		);
		expect(watchWords(m, bad, true)).toBe(
			'The watch found job failures up: the console puts redis back on its own.',
		);
		expect([clock(38_000), clock(-1), clock(61_400)]).toEqual(['0:38', '0:00', '1:01']);
		const at = Date.parse('2026-12-07T05:19:21Z');
		expect(moveDuring(m, bad, at)).toEqual({
			words: 'Background jobs paused 0:21 while redis goes back',
			alert: true,
		});
		// The put back step's own start, once GitHub lists it; else when the console asked; else now.
		const backing = progress({ steps: steps('failed'), putBack: { state: 'now', at: '2026-12-07T05:19:11Z' } });
		expect(moveDuring(backing, bad, at).words).toBe('Background jobs paused 0:10 while redis goes back');
		expect(moveDuring(m, { ...bad, putBackAt: null }, at).words).toBe(
			'Background jobs paused 0:00 while redis goes back',
		);
		const mongo = progress({ part: 'mongo', steps: steps('now') });
		expect(moveDuring(mongo, bad, at)).toEqual({ words: 'mongo goes back to db-1', alert: true });
		expect(moveDuring(m, w, at)).toEqual({ words: 'Background jobs running', alert: false });
		// Redis's switch: background jobs paused, counted from the step's start (A6).
		const switching = progress({ steps: steps('todo', 'now') });
		expect(moveDuring(switching, null, Date.parse('2026-12-07T05:06:08Z')).words).toBe(
			'Background jobs paused 0:38',
		);
		expect(moveDuring(progress({ part: 'search', steps: steps('todo', 'now') }), null, at).words).toBe(
			'Search reads “degraded” until the new index is ready',
		);
		expect(moveDuring(progress({ part: 'other' as never, steps: steps('todo', 'now') }), null, at).words).toBe('');
		const noTime = progress({
			steps: steps('todo', 'now').map((s) => (s.key === 'switch' ? { ...s, at: null } : s)),
		});
		expect(moveDuring(noTime, null, at).words).toBe(
			'Background jobs run until the switch (about 1 minute without them)',
		);
	});
});
