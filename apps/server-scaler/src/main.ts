import { type Socket, createSocket } from 'node:dgram';
import { pathToFileURL } from 'node:url';

import { CHECK_EVERY_MS } from './checks.js';
import { EdgeFigures, parseEdgeDatagram } from './edge.js';
import { scalingRulesSchema } from '@saha-textile/release-console-contracts/scaler';

import { type Io, diskIo, readJson } from './io.js';
import { OpsReader } from './ops.js';
import { ownServer } from './own-server.js';
import { Scaler } from './scaler.js';
import { type Settings, pathsOf, readSettings } from './settings.js';
import { SystemReader } from './system.js';
import { WATCH_EVERY_MS, WatchClient } from './watch.js';

export interface Running {
	socket: Socket;
	/** The edge's figures the scaler decides on (read by the tests). */
	edge: EdgeFigures;
	stop(): Promise<void>;
}

/**
 * Runs `tick` now and again `ms` after each round ends, one at a time (a slow round never overlaps the next); errors
 * are logged, never thrown. The answer stops it, once the round under way has ended.
 */
export function every(
	ms: number | (() => Promise<number>),
	tick: () => Promise<void>,
	log: (text: string) => void,
): () => Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	let stopped = false;
	let round: Promise<void> = Promise.resolve();
	const schedule = (wait: number) => {
		if (!stopped) timer = setTimeout(() => void next(), wait);
	};
	const next = async () => {
		round = tick().catch((error: unknown) =>
			log(`A round failed: ${error instanceof Error ? error.message : String(error)}`),
		);
		await round;
		if (stopped) return;
		schedule(typeof ms === 'number' ? ms : await ms());
	};
	void next();
	return async () => {
		stopped = true;
		clearTimeout(timer);
		await round;
	};
}

/** The time between two decision rounds: the layout's `every`, read again each round, or 30 s while unreadable. */
export async function decisionEvery(io: Io, rulesPath: string): Promise<number> {
	const rules = scalingRulesSchema.safeParse(await readJson(io, rulesPath));
	return rules.success ? rules.data.every * 1000 : 30_000;
}

/**
 * Starts the scaler: the edge's upstream lines on UDP, the checks every 5 s, the decisions every `every` seconds (the
 * layout's, read again each round; 30 s while it cannot be read), and the servers' health watcher every 10 s.
 */
export async function start(settings: Settings, log: (text: string) => void = console.log): Promise<Running> {
	const paths = pathsOf(settings);
	const edge = new EdgeFigures();
	const server = async () => (await ownServer(diskIo, paths.self))?.server ?? null;
	const scaler = new Scaler({
		paths,
		io: diskIo,
		fetch,
		now: Date.now,
		system: new SystemReader(settings.HOST_PROC, settings.HOST_CGROUP),
		edge,
		ops: new OpsReader(settings.OPS_URL, settings.OPS_TOKEN, fetch, server),
		watch: settings.OPS_TOKEN ? new WatchClient(settings.OPS_URL, settings.OPS_TOKEN, fetch, server) : null,
		edgeStatusUrl: settings.EDGE_STATUS_URL,
		log,
	});
	const socket = createSocket('udp4');
	socket.on('message', (datagram) => {
		const hit = parseEdgeDatagram(datagram.toString('utf8'));
		if (hit) edge.add(hit, Date.now());
	});
	await new Promise<void>((done, fail) => {
		socket.once('error', fail);
		socket.bind(settings.SYSLOG_PORT, () => done());
	});
	const stopChecks = every(CHECK_EVERY_MS, () => scaler.checkTick(), log);
	const stopDecisions = every(
		() => decisionEvery(diskIo, paths.rules),
		() => scaler.scaleTick(),
		log,
	);
	const stopWatch = every(WATCH_EVERY_MS, () => scaler.watchTick(), log);
	log(`Scaler started: checks every ${CHECK_EVERY_MS / 1000} s, edge lines on UDP ${settings.SYSLOG_PORT}`);
	return {
		socket,
		edge,
		stop: async () => {
			await Promise.all([stopChecks(), stopDecisions(), stopWatch()]);
			await new Promise<void>((done) => socket.close(() => done()));
		},
	};
}

export interface Program {
	start: (settings: Settings) => Promise<Pick<Running, 'stop'>>;
	onSignal: (signal: 'SIGTERM' | 'SIGINT', handler: () => void) => void;
	exit: (code: number) => void;
}

/** The real program: the scaler itself, the process's signals and its exit. */
export const program: Program = {
	start: (settings) => start(settings),
	onSignal: (signal, handler) => void process.once(signal, handler),
	exit: (code) => process.exit(code),
};

/**
 * Starts the scaler when this file is the program run (`node dist/main.js`), with its settings checked first, and stops
 * it on SIGTERM or SIGINT; imported (by a test) it starts nothing. Answers whether it started.
 */
export function startIfMain(
	entry: string | undefined,
	url: string,
	env: Record<string, string | undefined>,
	run: Program = program,
): boolean {
	if (!entry || pathToFileURL(entry).href !== url) return false;
	const settings = readSettings(env);
	void run.start(settings).then((running) => {
		const stop = () => void running.stop().then(() => run.exit(0));
		run.onSignal('SIGTERM', stop);
		run.onSignal('SIGINT', stop);
	});
	return true;
}

startIfMain(process.argv[1], import.meta.url, process.env);
