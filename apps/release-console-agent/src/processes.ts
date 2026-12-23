import { AGENT_PROCESSES_PER_CONTAINER } from '@saha-textile/release-console-contracts';

import type { AgentProcess } from '@saha-textile/release-console-contracts';

/**
 * The processes inside a container on a server (owner, 7 Dec 2026, msg 53 decision 7: "from /host/proc/<pid>
 * children if the agent can read them read-only"). The host's /proc is mounted read-only into the agent, and every
 * file read here is one Linux lets any user read: the container's main process and that one's children
 * (`/proc/<pid>/task/<pid>/children`), then each one's `stat`, and for the busiest its `status` and `cmdline`.
 *
 * That is the path as deployed: the agent has a PID namespace of its own (no `pid: host`, on purpose: it would list
 * every `docker exec` command line too), so the kernel shows every other container's pid in `cgroup.procs` as 0. The
 * cgroup's list is still asked first and used only when it names real pids (an agent sharing the host's PID
 * namespace); a list of zeros falls back to the main process and its children.
 */

/** Linux counts process CPU time in ticks of 1/100 s for every user program (USER_HZ). */
const TICKS_PER_S = 100;
/** The most processes of one container whose figures are read each frame. */
export const MAX_PIDS = 64;

/**
 * One process's CPU time (ticks), when it was read (ms) and when it started (ticks since boot), kept between frames
 * for its CPU share: a pid used again by another process starts at another time, and is not compared.
 */
export type ProcTicks = [ticks: number, atMs: number, start: number];

/** What `/proc/<pid>/stat` says: its short name, CPU ticks, threads, start (ticks since boot), resident pages. */
export interface ProcStat {
	command: string;
	ticks: number;
	threads: number;
	start: number;
	pages: number;
}

/** `/proc/<pid>/stat` → its figures; null when it is not that file (the name sits in brackets and may hold any). */
export function procStat(text: string): ProcStat | null {
	const open = text.indexOf('(');
	const close = text.lastIndexOf(')');
	if (open < 0 || close < open) return null;
	const f = text
		.slice(close + 1)
		.trim()
		.split(/\s+/)
		.map(Number);
	// After the name: state, ppid, …; utime and stime are the 12th and 13th, threads the 18th, start the 20th, rss the 22nd.
	if (f.length < 22) return null;
	const [utime, stime, threads, start, pages] = [f[11], f[12], f[17], f[19], f[21]] as [
		number,
		number,
		number,
		number,
		number,
	];
	if (![utime, stime, threads, start, pages].every(Number.isFinite)) return null;
	return { command: text.slice(open + 1, close).slice(0, 64), ticks: utime + stime, threads, start, pages };
}

/** `/proc/<pid>/status` → its resident memory in kB (`VmRSS`); null when it has none (a kernel thread). */
export function rssKbOf(text: string): number | null {
	const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(text);
	return m ? Number(m[1]) : null;
}

/** A list of process ids (`cgroup.procs`, one a line; `children`, one a word), at most MAX_PIDS. */
export function pidsOf(text: string): number[] {
	return text
		.split(/\s+/)
		.filter((w) => /^\d+$/.test(w) && w !== '0')
		.map(Number)
		.slice(0, MAX_PIDS);
}

/** A name that looks like it holds a secret: a flag, a setting, a query parameter or a header. */
const SECRET = /pass|pwd|secret|token|key|auth|credential|jwt|cookie|session|bearer|private|signature/i;
/** A login in an address (`scheme://user:pw@host`, the user may be empty); the password runs to the last `@`. */
const URL_LOGIN = /([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*):[^\s/]*@/gi;
/** A query parameter (`?token=…`, `&key=…`). */
const QUERY = /([?&;])([^=&#\s]+)=([^&#\s'"]*)/g;
/** A setting given as `name=value` (`MONGO_PASSWORD=…`, `--api-key=…`). */
const PAIR = /^(['"]?-{0,2}[A-Za-z0-9_.-]+)=(.*)$/;
const FLAG = /^-{1,2}[A-Za-z0-9_.-]+$/;
/** An HTTP header that carries a secret, and the scheme words before one (`Authorization: Bearer …`). */
const HEADER = /^(proxy-)?authorization:?$|^cookie:?$|^x-[a-z0-9-]*(key|token|secret|auth)[a-z0-9-]*:?$/i;
const SCHEME = /^(bearer|basic|token|digest)$/i;

/** One word with the secrets it holds itself hidden: a login in an address, secret query values, a secret setting. */
function maskWord(word: string): string {
	const t = word
		.replace(URL_LOGIN, '$1:{{password}}@')
		.replace(QUERY, (all: string, sep: string, name: string) =>
			SECRET.test(name) ? `${sep}${name}={{${name}}}` : all,
		);
	const pair = PAIR.exec(t);
	if (!pair || !SECRET.test(pair[1] as string)) return t;
	return `${pair[1]}={{${(pair[1] as string).replace(/^['"]?-*/, '')}}}`;
}

/** The name the word after this one is hidden as, or null: a secret flag, `-a`/`-p`, a secret header or scheme. */
function hidesNext(core: string): string | null {
	if (FLAG.test(core) && SECRET.test(core)) return core.replace(/^-+/, '');
	if (core === '-a' || core === '-p') return core.slice(1);
	return HEADER.test(core) || SCHEME.test(core) ? 'secret' : null;
}

/**
 * `/proc/<pid>/cmdline` (words split by NUL) → the command line with every value that may be a secret hidden, at most
 * 240 characters. The stack never puts a secret on a command line; this is the second lock, so when unsure it hides:
 * the word after a secret-looking flag (`--requirepass`, `--jwt`, even a value starting with `-`), after `-a` and `-p`
 * (redis-cli, mongosh), a password joined to `-p` (mysql), the password of `-u user:pw` (curl), logins in addresses
 * (`redis://:pw@host`), secret query values (`?token=`), secret settings (`SESSION_COOKIE=`) and headers
 * (`Authorization: Bearer …`). A script given as one word (`sh -c "…"`) is read word by word too.
 */
export function argsOf(cmdline: string): string {
	const words = cmdline
		.split('\0')
		.flatMap((w) => w.split(/\s+/))
		.filter((w) => w !== '');
	const out: string[] = [];
	let hide: string | null = null;
	let login = false;
	for (const word of words) {
		const core = word.replace(/^['"]+|['"]+$/g, '');
		if (hide !== null) {
			// `Authorization: Bearer …`: the scheme stays, the word after it goes.
			if (SCHEME.test(core)) out.push(word);
			else {
				out.push(`{{${hide}}}`);
				hide = null;
			}
			continue;
		}
		if (login) {
			login = false;
			out.push(word.replace(/:.*$/, ':{{password}}'));
			continue;
		}
		if (/^-p[^-]/.test(core)) {
			out.push('-p{{p}}');
			continue;
		}
		login = core === '-u' || core === '--user';
		out.push(maskWord(word));
		hide = hidesNext(core);
	}
	return out.join(' ').slice(0, 240);
}

/** Where one container's processes are: the host's /proc, its cgroup folder (when it was found) and its main pid. */
export interface ProcessPlace {
	hostProc: string;
	cgroupDir: string | null;
	pid: number;
}

/**
 * The container's busiest processes now (CPU since the last frame first, then memory). `before` holds each
 * process's last CPU reading; this frame's go into `next`. Nothing when /proc could not be read.
 */
export async function readProcesses(
	read: (path: string) => Promise<string>,
	place: ProcessPlace,
	before: Map<number, ProcTicks>,
	next: Map<number, ProcTicks>,
	now: number,
	uptimeS: number | null,
): Promise<AgentProcess[]> {
	const text = (path: string) => read(path).catch(() => '');
	const { hostProc, cgroupDir, pid } = place;
	let pids = cgroupDir ? pidsOf(await text(`${cgroupDir}/cgroup.procs`)) : [];
	if (!pids.length) pids = [pid, ...pidsOf(await text(`${hostProc}/${pid}/task/${pid}/children`))].slice(0, MAX_PIDS);
	const seen: { pid: number; stat: ProcStat; cpu: number | null }[] = [];
	for (const p of pids) {
		const stat = procStat(await text(`${hostProc}/${p}/stat`));
		if (!stat) continue;
		const last = before.get(p);
		next.set(p, [stat.ticks, now, stat.start]);
		// Only the same process (the same start) is compared: a pid used again by another one has no share yet.
		const cpu =
			last && last[2] === stat.start && now > last[1] && stat.ticks >= last[0]
				? Math.round(((stat.ticks - last[0]) / TICKS_PER_S / ((now - last[1]) / 1000)) * 1000) / 10
				: null;
		seen.push({ pid: p, stat, cpu });
	}
	const busiest = seen
		.sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || b.stat.pages - a.stat.pages)
		.slice(0, AGENT_PROCESSES_PER_CONTAINER);
	const out: AgentProcess[] = [];
	for (const { pid: p, stat, cpu } of busiest) {
		const [status, cmdline] = await Promise.all([
			text(`${hostProc}/${p}/status`),
			text(`${hostProc}/${p}/cmdline`),
		]);
		// Still the same process after those reads: one that ended, its pid used again, would lend another's words.
		if (procStat(await text(`${hostProc}/${p}/stat`))?.start !== stat.start) continue;
		out.push({
			pid: p,
			command: stat.command,
			args: argsOf(cmdline) || stat.command,
			cpu,
			rssKb: rssKbOf(status),
			threads: stat.threads,
			elapsedS: uptimeS === null ? null : Math.max(0, Math.round(uptimeS - stat.start / TICKS_PER_S)),
		});
	}
	return out;
}
