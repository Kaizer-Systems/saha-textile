import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { type KitBlock, KitBlocks } from '../kit/blocks';

/** The failures the console knows how to walk the owner through. */
export type Trouble =
	| 'helper'
	| 'docker'
	| 'stack-down'
	| 'mongo-login'
	| 'certificate'
	| 'port-taken'
	| 'pipeline-busy'
	| 'checks-refused'
	| 'run-failed'
	| 'infisical'
	| 'disk'
	| 'key'
	| 'errors'
	| 'server-container'
	| 'server-disk'
	| 'server-clock'
	| 'server-rotation'
	| 'agent';

/** Each failure's steps, in order; text between backticks is a command, shown as code. */
export const TROUBLE_STEPS: Record<Trouble, string[]> = {
	helper: [
		'From the main folder, run `pnpm console:up`; it starts the Mac helper beside the console.',
		'If port 4419 is taken, `lsof -nP -iTCP:4419 -sTCP:LISTEN` names the program using it.',
		'The helper refuses to start from a worktree; start it from the main folder.',
	],
	docker: [
		'Open Docker Desktop and wait until it says the engine is running.',
		'`docker info` in a terminal answers once Docker is up.',
		'If Docker Desktop hangs, quit it fully and open it again; the stack’s data volumes are kept.',
	],
	'stack-down': [
		'On Ship › Live deploy, “Write stack files”, then “Start the stack”.',
		'In a terminal from the main folder, `pnpm stack:up` does the same and shows each step.',
		'`pnpm stack:status` lists what runs and what does not; Run › Live logs shows why a container stopped.',
	],
	'mongo-login': [
		'The stack’s database logins come from Infisical: `pnpm stack:env` writes them again, then `pnpm stack:up`.',
		'`pnpm stack:logs` shows the database’s own message.',
		'Never turn the database login off to get past it; the stack runs with logins like production.',
	],
	certificate: [
		'`pnpm stack:certs` from the main folder makes the local certificates again.',
		'Then `pnpm stack:up` starts the edge with them.',
	],
	'port-taken': [
		'`lsof -nP -iTCP:PORT -sTCP:LISTEN` (with the port in the message) names the program using it.',
		'Stop that program, or the other copy of the console or the stack, then try again.',
	],
	'pipeline-busy': [
		'One run at a time: Recent runs shows the one in progress.',
		'Wait for it, or stop it with your PIN, then start again.',
	],
	'checks-refused': [
		'The checks stage rebuilds the apps under the running `pnpm dev` servers, so it refuses to start.',
		'Stop those servers, or start from the proof stage instead.',
	],
	'run-failed': [
		'Read the output of the stage that failed (Recent runs › Output).',
		'Fix the cause, then start again from that stage with “From …” instead of running every stage.',
		'The checks stage refuses to run while `pnpm dev` servers are up; stop them or start from the proof stage.',
	],
	infisical: [
		'Run `infisical login` in a terminal; the console reads Infisical with your own login.',
		'Then `pnpm console:env` for the console’s keys, or “Read again” on Run › Secrets.',
	],
	disk: [
		'Empty the Trash; files moved there still take space.',
		'In a terminal, `docker system df` shows what Docker keeps on disk.',
		'`docker builder prune` frees build cache and `docker image prune` removes images no container uses; neither touches the stack’s data volumes.',
		'Large caches are listed by `du -sh ~/Library/Caches/* | sort -h | tail`.',
	],
	key: [
		'Create a new key at the vendor (Project settings › Connections shows how for each kind).',
		'Save it in Infisical under the same name, then run `pnpm console:env` on this Mac.',
		'On Connections, “Check” confirms the new key at once.',
	],
	errors: [
		'Open Run › Live logs › Errors only to see the failing requests.',
		'Watch › APM shows which route is failing and since when.',
	],
	'server-container': [
		'Run › Fleet › the server › the container shows its restarts, its memory against its limit and its health checks.',
		'Run › Live logs for that container shows why it stopped or fails its check.',
		'A container that runs out of memory needs a higher limit in its Compose part, or less load; change it through a release, never by hand on the server.',
	],
	'server-disk': [
		'Run › Fleet › the server shows what fills its disk.',
		'Each release keeps the files of the last 3 releases; older ones go when the next release finishes.',
		'If the data itself has grown, resize the server’s volume in DigitalOcean (Cloud › Droplets).',
	],
	// The alert's own card has room for the first two.
	'server-clock': [
		'On the server, `systemctl status chrony` shows whether it runs, `chronyc tracking` how far off the clock is, and `chronyc sources` its time servers, reached through UDP 123 and TCP 4460 outwards.',
		'The next release puts back whatever is missing; on the console’s own server, Deploy tools does with `start`. A release stops while the clock is over 5 seconds off.',
		'Not reported, or the report stopped: `systemctl status saha-textile-clock-status.timer` on the server. It writes status/clock.json every minute (in /opt/saha-textile, or /opt/saha-textile-release-console on the console’s own server), which the agent sends.',
		'chrony corrects a running clock a little at a time, at most 5 seconds each minute: the alert ends by itself once the offset is back under 500 ms.',
	],
	'server-rotation': [
		'Run › Load balancing › Servers (and Edge › Cloudflare › Server rotation) shows what each watcher sees of each server and whether its addresses are in Cloudflare.',
		'A server taken out comes back by itself once two watchers see it healthy for a minute; the alert then ends. Run › Fleet › the server and its live logs show why it fails its ready address.',
		'A server kept in holds a name’s last address, which is never removed: until it is healthy again, its visitors may see errors. Another server holding the same names lets the watchers take it out.',
	],
	agent: [
		'If DigitalOcean still shows the server running (Cloud › Droplets), the agent or its way out to the console is down.',
		'On the server, `docker compose -p saha-textile-release-console-agent ps` shows whether the agent runs; it starts again by itself unless it was stopped.',
		'Enrolling a server again stops its old key: save the new AGENT_KEY in Infisical /servers/<name>, then start the agent again.',
	],
};

/** The failure a message describes, if the console knows it. */
export function troubleFor(message: string | null | undefined): Trouble | null {
	const m = message ?? '';
	if (!m) return null;
	if (/already running/i.test(m)) return 'pipeline-busy';
	if (/checks stage rebuilds/i.test(m)) return 'checks-refused';
	if (/Mac helper/i.test(m)) return 'helper';
	if (/Cannot connect to the Docker daemon|Docker (is )?not running|docker daemon/i.test(m)) return 'docker';
	if (/Authentication failed|MongoServerError|bad auth|NOAUTH|WRONGPASS/i.test(m)) return 'mongo-login';
	if (/certificate|mkcert|\.pem\b/i.test(m)) return 'certificate';
	if (/EADDRINUSE|address already in use|port is already allocated/i.test(m)) return 'port-taken';
	if (/infisical/i.test(m)) return 'infisical';
	if (/ENOSPC|no space left/i.test(m)) return 'disk';
	return null;
}

/** “What to do” for a failure: its steps as a lane, commands as code. */
@Component({
	selector: 'rc-trouble-steps',
	imports: [KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-blocks [blocks]="blocks()" />
	`,
})
export class TroubleSteps {
	readonly trouble = input<Trouble | null>(null);
	protected readonly steps = computed(() => {
		const t = this.trouble();
		return t ? TROUBLE_STEPS[t] : [];
	});
	/** The approved kit's steps card: what to do, one line each. */
	protected readonly blocks = computed<KitBlock[]>(() =>
		this.steps().length
			? [
					{
						k: 'card',
						title: 'What to do',
						icon: 'tabler/list-check',
						items: [{ k: 'list', items: this.steps().map((s) => s.replace(/`/g, '')) }],
					},
				]
			: [],
	);
}
