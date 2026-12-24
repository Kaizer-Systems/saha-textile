import { agentFrameSchema, agentNameSchema } from '@saha-textile/release-console-contracts';

import { backupOf, bootOf } from './backup.js';
import { type CpuUsage, cpuShare, readCgroup } from './cgroup.js';
import { type ContainerFigures, type CpuTicks, containerOf, idOf, pidOf, statsOf, volumesOf } from './docker.js';
import { EdgeReader } from './edge-log.js';
import { addressesOf, linksOf } from './links.js';
import { coreShares, coreTicks, cpuOf, load1, memory, network, uptime } from './proc.js';
import { type ProcTicks, readProcesses } from './processes.js';
import { ReadyMemory } from './ready.js';
import { clockOf } from './clock.js';
import { scalerFields } from './scaler.js';
import { SlowQueryReader } from './slow-log.js';
import { dockerVersion, osName } from './system.js';

import type { Buffered } from './buffer.js';

/** One frame read now, signed twice: as it goes live, and marked as backlog for the agent's own disk. */
export interface Fresh {
	live: Buffered;
	kept: Buffered;
}
import type { AgentContainer, AgentEnvelope, AgentFrame, AgentVolume } from '@saha-textile/release-console-contracts';
import type { AgentScalerFields } from '@saha-textile/release-console-contracts/scaler';

/** What the agent reads, so tests run without a machine: files, the disk, Docker's fixed calls, the time. */
export interface AgentIo {
	readFile(path: string): Promise<string>;
	disk(): Promise<{ total: number; used: number } | null>;
	docker(path: string): Promise<unknown>;
	/** Docker's log call (the edge's request log), line by line; answers how many lines came. */
	dockerLogs(path: string, each: (line: string) => void): Promise<number>;
	now(): number;
}
export interface AgentConfig {
	server: string;
	environment: string;
	/** Where the host's /proc is mounted (read only). */
	hostProc: string;
	/** Where the host's cgroup v2 tree is mounted (read only), with no slash at the end. */
	cgroupRoot: string;
	/** Where the host's /opt/saha-textile/status is mounted (read only): the nightly backup's state and the clock. */
	statusDir?: string;
	/** Where the host's /etc/os-release is mounted (read only): the system D2.3's title names. */
	osRelease?: string;
	/** Where the server's scaler's out/ folder is mounted (read only): its state, for the three scaler fields. */
	scalerDir?: string;
}

const isId = (id: string) => /^[0-9a-f]{12,64}$/.test(id);
/** Docker walks every file to size a volume, so the sizes are read this often at most. */
export const VOLUMES_EVERY_MS = 10 * 60_000;
/** The system and Docker's version change only with an upgrade: read this often at most. */
export const SYSTEM_EVERY_MS = 10 * 60_000;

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
	/** Each container process's last CPU time, by its pid on the host. */
	private procTicks = new Map<number, ProcTicks>();
	/** The edge's request log, read on from where the last frame's read ended. */
	private readonly edge: EdgeReader;
	/** The volumes' sizes as last read, and when. */
	private volumes: { at: number; list: AgentVolume[] } | null = null;
	/** MongoDB's slow-query log, read on from where the last frame's read ended. */
	private readonly slow: SlowQueryReader;
	/** Each container's last restart, measured once Docker's times say it (Q12). */
	private readonly ready = new ReadyMemory();
	/** The system and Docker's version as last read, and when. */
	private system: { at: number; os: string | null; docker: string | null } | null = null;

	constructor(
		private readonly cfg: AgentConfig,
		private readonly io: AgentIo,
		private readonly sign: (frame: string) => AgentEnvelope,
		/** The first frame's number: past every frame kept on the disk (backlog.ts), so answers never mix them up. */
		firstSeq = 0,
	) {
		this.seq = firstSeq;
		this.edge = new EdgeReader((path, each) => this.io.dockerLogs(path, each));
		this.slow = new SlowQueryReader((path, each) => this.io.dockerLogs(path, each));
	}

	private read(file: string): Promise<string> {
		return this.io.readFile(`${this.cfg.hostProc}/${file}`).catch(() => '');
	}

	/**
	 * Everything one frame says, read now: the frame the console reads (agentFrameSchema), and the scaler's three fields
	 * beside it (agentScalerFieldsSchema; a console that does not know them leaves them).
	 */
	async frame(): Promise<AgentFrame & AgentScalerFields> {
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
		const upS = uptime(up);
		const listed = await this.io.docker('/containers/json?all=1').catch(() => []);
		const containers: AgentContainer[] = [];
		const tables: { name: string; text: string }[] = [];
		const ips = new Map<string, string>();
		// Only this frame's containers keep a reading, so gone ones are forgotten.
		const nextUsage = new Map<string, CpuUsage>();
		const nextTicks = new Map<string, CpuTicks>();
		const nextProcs = new Map<number, ProcTicks>();
		const edges: string[] = [];
		let mongo: string | null = null;
		for (const l of Array.isArray(listed) ? listed : []) {
			const id = idOf(l);
			if (!isId(id)) continue;
			const facts = await this.io.docker(`/containers/${id}/json`).catch(() => null);
			const pid = pidOf(facts);
			const cgroup = await this.fromCgroup(id, pid, nextUsage);
			const figures = cgroup?.figures ?? (await this.fromDocker(id, nextTicks));
			const c = containerOf(l, facts, figures);
			// Only names the console accepts travel (Compose names are lower-case words).
			if (!agentNameSchema.safeParse(c.name).success) continue;
			const ready = this.ready.of(id, facts);
			if (ready !== null) c.readyS = ready;
			containers.push(c);
			// The edge's request log is read only from the edge (its Compose service), only while it runs.
			if (c.service === 'edge' && c.state === 'running') edges.push(id);
			// MongoDB's slow-query log only from mongo (its Compose service), only while it runs.
			if (c.service === 'mongo' && c.state === 'running') mongo ??= id;
			for (const ip of addressesOf(facts)) ips.set(ip, c.name);
			if (pid) {
				tables.push({
					name: c.name,
					text: `${await this.read(`${pid}/net/tcp`)}\n${await this.read(`${pid}/net/tcp6`)}`,
				});
				const processes = await readProcesses(
					(path) => this.io.readFile(path),
					{ hostProc: this.cfg.hostProc, cgroupDir: cgroup?.dir ?? null, pid },
					this.procTicks,
					nextProcs,
					this.io.now(),
					upS,
				);
				if (processes.length) c.processes = processes;
			}
		}
		this.usage = nextUsage;
		this.ticks = nextTicks;
		this.procTicks = nextProcs;
		this.ready.turn();
		const requests = await this.edge.read(edges, () => this.io.now());
		const slowQueries = await this.slow.read(mongo, () => this.io.now());
		const system = await this.systemFacts();
		const volumes = await this.volumeSizes();
		const backup = this.cfg.statusDir
			? backupOf(await this.status('last-backup'), await this.status('last-backup-failed'))
			: null;
		const boot = this.cfg.statusDir ? bootOf(await this.status('last-boot-failed')) : null;
		const clock = this.cfg.statusDir ? clockOf(await this.status('clock.json')) : null;
		const scaler = await scalerFields(
			(path) => this.io.readFile(path),
			{ scalerDir: this.cfg.scalerDir, hostProc: this.cfg.hostProc },
			this.io.now(),
		);
		const frame = agentFrameSchema.parse({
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
				uptimeS: upS,
				os: system.os,
				docker: system.docker,
			},
			containers,
			links: linksOf(tables, ips),
			...(volumes ? { volumes } : {}),
			...(backup ? { backup } : {}),
			...(boot ? { boot } : {}),
			...(clock ? { clock } : {}),
			...(requests ? { requests } : {}),
			...(slowQueries ? { slowQueries } : {}),
		});
		return { ...frame, ...scaler };
	}

	/** One of the status files, or null when it is not there. */
	private status(name: string): Promise<string | null> {
		return this.io.readFile(`${this.cfg.statusDir}/${name}`).catch(() => null);
	}

	/** The system (the host's os-release) and Docker's version: read again every 10 minutes; null where unreadable. */
	private async systemFacts(): Promise<{ os: string | null; docker: string | null }> {
		const now = this.io.now();
		if (this.system && now - this.system.at < SYSTEM_EVERY_MS) return this.system;
		const text = this.cfg.osRelease ? await this.io.readFile(this.cfg.osRelease).catch(() => '') : '';
		const answer = await this.io.docker('/version').catch(() => null);
		this.system = { at: now, os: osName(text), docker: dockerVersion(answer) };
		return this.system;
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

	/** A container's figures from its cgroup files (AGENT-PROTOCOL.md), and their folder; null when they cannot be read. */
	private async fromCgroup(
		id: string,
		pid: number | null,
		next: Map<string, CpuUsage>,
	): Promise<{ figures: ContainerFigures; dir: string } | null> {
		if (pid === null) return null;
		const reading = await readCgroup(
			(path) => this.io.readFile(path),
			{ cgroupRoot: this.cfg.cgroupRoot, hostProc: this.cfg.hostProc, id, pid },
			() => this.io.now(),
		);
		if (!reading) return null;
		next.set(id, reading.usage);
		return { figures: { ...reading.figures, cpu: cpuShare(reading.usage, this.usage.get(id)) }, dir: reading.dir };
	}

	/** The fallback: Docker's one-shot stats call; null when Docker has none. */
	private async fromDocker(id: string, next: Map<string, CpuTicks>): Promise<ContainerFigures | null> {
		const stats = await this.io.docker(`/containers/${id}/stats?stream=false&one-shot=true`).catch(() => null);
		if (!stats) return null;
		const { figures, ticks } = statsOf(stats, this.ticks.get(id));
		if (ticks) next.set(id, ticks);
		return figures;
	}

	/**
	 * The next frame, read now and signed, ready to wait for the console; and its backlog copy, which fills only the
	 * console's history and so leaves out the processes (they are of the moment, and would fill the disk).
	 */
	async next(): Promise<Fresh> {
		const frame = await this.frame();
		const at = Date.parse(frame.at);
		// JSON leaves out a key whose value is undefined.
		const history = {
			...frame,
			containers: frame.containers.map((c) => ({ ...c, processes: undefined })),
			backlog: true,
		};
		return {
			live: { seq: frame.seq, at, envelope: this.sign(JSON.stringify(frame)) },
			kept: { seq: frame.seq, at, envelope: this.sign(JSON.stringify(history)) },
		};
	}
}
