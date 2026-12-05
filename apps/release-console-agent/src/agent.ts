import { agentFrameSchema, agentNameSchema } from '@saha-textile/release-console-contracts';

import { type CpuTicks, containerOf, idOf, pidOf, statsOf } from './docker.js';
import { addressesOf, linksOf } from './links.js';
import { coreShares, coreTicks, cpuOf, load1, memory, network, uptime } from './proc.js';

import type { AgentContainer, AgentEnvelope, AgentFrame, AgentPace } from '@saha-textile/release-console-contracts';

/** What the agent touches, so tests run without a machine: files, the disk, Docker's fixed calls, the console. */
export interface AgentIo {
	readFile(path: string): Promise<string>;
	disk(): Promise<{ total: number; used: number } | null>;
	docker(path: string): Promise<unknown>;
	/** Sends one signed frame; the console's pace, or null when it refused or did not answer. */
	post(envelope: AgentEnvelope): Promise<AgentPace | null>;
	now(): number;
}
export interface AgentConfig {
	server: string;
	environment: string;
	/** Where the host's /proc is mounted (read only). */
	hostProc: string;
}

const SLOW_MS = 30_000;
const isId = (id: string) => /^[0-9a-f]{12,64}$/.test(id);

/**
 * One server's agent: reads the machine and its containers, signs the frame and sends it; the console's
 * answer sets how often (2 s while someone has Fleet open, 30 s otherwise). It never runs a command.
 */
export class Agent {
	private seq = 0;
	private cores: [number, number][] = [];
	private readonly ticks = new Map<string, CpuTicks>();
	/** How long to wait before the next frame. */
	everyMs = SLOW_MS;

	constructor(
		private readonly cfg: AgentConfig,
		private readonly io: AgentIo,
		private readonly sign: (frame: string) => AgentEnvelope,
	) {}

	private read(file: string): Promise<string> {
		return this.io.readFile(`${this.cfg.hostProc}/${file}`).catch(() => '');
	}

	/** Everything one frame says, read now. */
	async frame(): Promise<AgentFrame> {
		const [stat, meminfo, netdev, loadavg, up, disk] = await Promise.all([
			this.read('stat'),
			this.read('meminfo'),
			this.read('net/dev'),
			this.read('loadavg'),
			this.read('uptime'),
			this.io.disk().catch(() => null),
		]);
		const ticks = coreTicks(stat);
		const cores = coreShares(this.cores, ticks);
		this.cores = ticks;
		const mem = memory(meminfo);
		const net = network(netdev);
		const listed = await this.io.docker('/containers/json?all=1').catch(() => []);
		const containers: AgentContainer[] = [];
		const tables: { name: string; text: string }[] = [];
		const ips = new Map<string, string>();
		for (const l of Array.isArray(listed) ? listed : []) {
			const id = idOf(l);
			if (!isId(id)) continue;
			const facts = await this.io.docker(`/containers/${id}/json`).catch(() => null);
			const stats = await this.io.docker(`/containers/${id}/stats?stream=false&one-shot=true`).catch(() => null);
			const figures = stats ? statsOf(stats, this.ticks.get(id)) : null;
			if (figures?.ticks) this.ticks.set(id, figures.ticks);
			const c = containerOf(l, facts, figures?.figures ?? null);
			// Only names the console accepts travel (Compose names are lower-case words).
			if (!agentNameSchema.safeParse(c.name).success) continue;
			containers.push(c);
			for (const ip of addressesOf(facts)) ips.set(ip, c.name);
			const pid = pidOf(facts);
			if (pid)
				tables.push({
					name: c.name,
					text: `${await this.read(`${pid}/net/tcp`)}\n${await this.read(`${pid}/net/tcp6`)}`,
				});
		}
		return agentFrameSchema.parse({
			v: 1,
			server: this.cfg.server,
			environment: this.cfg.environment,
			at: new Date(this.io.now()).toISOString(),
			seq: this.seq++,
			host: {
				cores,
				cpu: cpuOf(cores),
				memTotal: mem.total,
				memUsed: mem.used,
				diskTotal: disk?.total ?? null,
				diskUsed: disk?.used ?? null,
				netRx: net.rx,
				netTx: net.tx,
				load1: load1(loadavg),
				uptimeS: uptime(up),
			},
			containers,
			links: linksOf(tables, ips),
		});
	}

	/** Reads, signs and sends one frame; how long to wait before the next. */
	async tick(): Promise<number> {
		const envelope = this.sign(JSON.stringify(await this.frame()));
		const pace = await this.io.post(envelope).catch(() => null);
		this.everyMs = pace?.everyMs ?? SLOW_MS;
		return this.everyMs;
	}
}
