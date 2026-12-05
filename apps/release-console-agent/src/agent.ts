import { agentFrameSchema, agentNameSchema } from '@saha-textile/release-console-contracts';

import { type CpuUsage, cpuShare, readCgroup } from './cgroup.js';
import { type ContainerFigures, type CpuTicks, containerOf, idOf, pidOf, statsOf } from './docker.js';
import { addressesOf, linksOf } from './links.js';
import { coreShares, coreTicks, cpuOf, load1, memory, network, uptime } from './proc.js';

import type { Buffered } from './buffer.js';
import type { AgentContainer, AgentEnvelope, AgentFrame } from '@saha-textile/release-console-contracts';

/** What the agent reads, so tests run without a machine: files, the disk, Docker's fixed calls, the time. */
export interface AgentIo {
	readFile(path: string): Promise<string>;
	disk(): Promise<{ total: number; used: number } | null>;
	docker(path: string): Promise<unknown>;
	now(): number;
}
export interface AgentConfig {
	server: string;
	environment: string;
	/** Where the host's /proc is mounted (read only). */
	hostProc: string;
	/** Where the host's cgroup v2 tree is mounted (read only), with no slash at the end. */
	cgroupRoot: string;
}

const isId = (id: string) => /^[0-9a-f]{12,64}$/.test(id);

/**
 * One server's agent: reads the machine and its containers and signs each frame; the console link (link.ts)
 * carries it. It never runs a command.
 */
export class Agent {
	private seq = 0;
	private cores: [number, number][] = [];
	/** Each container's last CPU reading, by id: its cgroup's CPU time, or Docker's counters. */
	private usage = new Map<string, CpuUsage>();
	private ticks = new Map<string, CpuTicks>();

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
		// Only this frame's containers keep a reading, so gone ones are forgotten.
		const nextUsage = new Map<string, CpuUsage>();
		const nextTicks = new Map<string, CpuTicks>();
		for (const l of Array.isArray(listed) ? listed : []) {
			const id = idOf(l);
			if (!isId(id)) continue;
			const facts = await this.io.docker(`/containers/${id}/json`).catch(() => null);
			const pid = pidOf(facts);
			const figures = (await this.fromCgroup(id, pid, nextUsage)) ?? (await this.fromDocker(id, nextTicks));
			const c = containerOf(l, facts, figures);
			// Only names the console accepts travel (Compose names are lower-case words).
			if (!agentNameSchema.safeParse(c.name).success) continue;
			containers.push(c);
			for (const ip of addressesOf(facts)) ips.set(ip, c.name);
			if (pid)
				tables.push({
					name: c.name,
					text: `${await this.read(`${pid}/net/tcp`)}\n${await this.read(`${pid}/net/tcp6`)}`,
				});
		}
		this.usage = nextUsage;
		this.ticks = nextTicks;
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

	/** A container's figures from its cgroup files (AGENT-PROTOCOL.md); null when they cannot be read. */
	private async fromCgroup(
		id: string,
		pid: number | null,
		next: Map<string, CpuUsage>,
	): Promise<ContainerFigures | null> {
		if (pid === null) return null;
		const reading = await readCgroup(
			(path) => this.io.readFile(path),
			{ cgroupRoot: this.cfg.cgroupRoot, hostProc: this.cfg.hostProc, id, pid },
			() => this.io.now(),
		);
		if (!reading) return null;
		next.set(id, reading.usage);
		return { ...reading.figures, cpu: cpuShare(reading.usage, this.usage.get(id)) };
	}

	/** The fallback: Docker's one-shot stats call; null when Docker has none. */
	private async fromDocker(id: string, next: Map<string, CpuTicks>): Promise<ContainerFigures | null> {
		const stats = await this.io.docker(`/containers/${id}/stats?stream=false&one-shot=true`).catch(() => null);
		if (!stats) return null;
		const { figures, ticks } = statsOf(stats, this.ticks.get(id));
		if (ticks) next.set(id, ticks);
		return figures;
	}

	/** The next frame, read now and signed, ready to wait for the console. */
	async next(): Promise<Buffered> {
		const frame = await this.frame();
		return { seq: frame.seq, at: Date.parse(frame.at), envelope: this.sign(JSON.stringify(frame)) };
	}
}
