import { agentFrameSchema, agentNameSchema } from '@saha-textile/release-console-contracts';

import { backupOf } from './backup.js';
import { type CpuUsage, cpuShare, readCgroup } from './cgroup.js';
import { type ContainerFigures, type CpuTicks, containerOf, idOf, pidOf, statsOf, volumesOf } from './docker.js';
import { addressesOf, linksOf } from './links.js';
import { coreShares, coreTicks, cpuOf, load1, memory, network, uptime } from './proc.js';

import type { Buffered } from './buffer.js';

/** One frame read now, signed twice: as it goes live, and marked as backlog for the agent's own disk. */
export interface Fresh {
	live: Buffered;
	kept: Buffered;
}
import type { AgentContainer, AgentEnvelope, AgentFrame, AgentVolume } from '@saha-textile/release-console-contracts';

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
	/** Where the host's /opt/saha-textile/status is mounted (read only): the nightly backup's state. */
	statusDir?: string;
}

const isId = (id: string) => /^[0-9a-f]{12,64}$/.test(id);
/** Docker walks every file to size a volume, so the sizes are read this often at most. */
export const VOLUMES_EVERY_MS = 10 * 60_000;

/**
 * One server's agent: reads the machine and its containers and signs each frame; the console link (link.ts)
 * carries it. It never runs a command.
 */
export class Agent {
	private seq: number;
	private cores: [number, number][] = [];
	/** Each container's last CPU reading, by id: its cgroup's CPU time, or Docker's counters. */
	private usage = new Map<string, CpuUsage>();
	private ticks = new Map<string, CpuTicks>();
	/** The volumes' sizes as last read, and when. */
	private volumes: { at: number; list: AgentVolume[] } | null = null;

	constructor(
		private readonly cfg: AgentConfig,
		private readonly io: AgentIo,
		private readonly sign: (frame: string) => AgentEnvelope,
		/** The first frame's number: past every frame kept on the disk (backlog.ts), so answers never mix them up. */
		firstSeq = 0,
	) {
		this.seq = firstSeq;
	}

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
		const volumes = await this.volumeSizes();
		const backup = this.cfg.statusDir
			? backupOf(await this.status('last-backup'), await this.status('last-backup-failed'))
			: null;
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
			...(volumes ? { volumes } : {}),
			...(backup ? { backup } : {}),
		});
	}

	/** One of the status files, or null when it is not there. */
	private status(name: string): Promise<string | null> {
		return this.io.readFile(`${this.cfg.statusDir}/${name}`).catch(() => null);
	}

	/** The volumes' sizes: read again every 10 minutes; kept from the last read meanwhile; none when Docker refuses. */
	private async volumeSizes(): Promise<AgentVolume[] | null> {
		const now = this.io.now();
		if (this.volumes && now - this.volumes.at < VOLUMES_EVERY_MS) return this.volumes.list;
		const df = await this.io.docker('/system/df?type=volume').catch(() => null);
		if (df === null) return this.volumes?.list ?? null;
		this.volumes = { at: now, list: volumesOf(df) };
		return this.volumes.list;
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

	/** The next frame, read now and signed, ready to wait for the console; and its backlog copy. */
	async next(): Promise<Fresh> {
		const frame = await this.frame();
		const at = Date.parse(frame.at);
		return {
			live: { seq: frame.seq, at, envelope: this.sign(JSON.stringify(frame)) },
			kept: { seq: frame.seq, at, envelope: this.sign(JSON.stringify({ ...frame, backlog: true })) },
		};
	}
}
