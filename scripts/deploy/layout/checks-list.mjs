/**
 * Every guideline check a layout goes through (Servers Anywhere brief A10), by id. A check either stops the layout,
 * because the shop would break, or warns, because it would work but worse than recommended; a warning can be
 * accepted in writing (the layout's `accepted:` list). The same ids are in LAYOUT_CHECKS in
 * packages/release-console-contracts/src/layout.ts, which the Release Console shows (a test compares them).
 * @type {Record<string, { level: 'stop' | 'warn', why: string }>}
 */
export const CHECKS = {
	'part-twice': {
		level: 'stop',
		why: 'A part runs on one server; two copies of its data or its queue would disagree.',
	},
	'part-missing': { level: 'stop', why: 'The shop cannot run without every one of its parts.' },
	'server-folder': { level: 'stop', why: 'Nothing can be deployed to a server whose /servers folder is missing.' },
	'server-address': {
		level: 'stop',
		why: "The other servers reach a server's parts on its private address, kept in Infisical as PRIVATE_IP.",
	},
	'server-unreachable': { level: 'stop', why: 'Nothing can be deployed to a server the deploy cannot reach.' },
	'data-move': {
		level: 'stop',
		why: 'Moving the database, Redis or search moves data, so it is never a side effect of a deploy (brief A6).',
	},
	'move-disk': { level: 'stop', why: 'The copy would fail half-way.' },
	'volume-change': {
		level: 'stop',
		why: "A part's data stays where it is when a volume is added or taken away, so the part would start empty.",
	},
	'mongo-members': {
		level: 'stop',
		why: "The database's members each run on a server of their own, and a set needs two that can lead to choose a new primary; new members copy their data from one that stays.",
	},
	'mongo-ports': {
		level: 'stop',
		why: "Each member's port is its place in the layout's order of members; a member whose port changed would no longer be found by the others.",
	},
	'search-copies': {
		level: 'stop',
		why: 'Each search copy runs on a server of its own, as many servers as copies.search.',
	},
	'redis-copies': {
		level: 'stop',
		why: 'The main Redis and each standby run on a server of their own, and three Sentinels on three servers choose a new main when it stops.',
	},
	'acceptance-ended': {
		level: 'stop',
		why: 'An acceptance ends when its warning no longer applies; if the warning comes back it must be accepted again.',
	},
	'api-db-same-region': {
		level: 'warn',
		why: "Every request waits for the round trip between regions (blr1 and sgp1 are about 30-40 ms apart each way), the regions' private networks must be joined, and DigitalOcean may charge for the traffic.",
	},
	'shop-api-same-region': { level: 'warn', why: 'Server-side rendering waits for the API on every page.' },
	'console-with-shop': { level: 'warn', why: "A break-in on the shop would reach the console's keys." },
	'server-memory': { level: 'warn', why: 'Containers may be stopped for running out of memory.' },
	'copies-one': { level: 'warn', why: 'A crash means downtime until the restart.' },
	'data-volume': { level: 'warn', why: 'Rebuilding the server would lose its data, except from backups.' },
};
