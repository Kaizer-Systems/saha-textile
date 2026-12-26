/**
 * A stand-in `docker` for the server scripts' tests, which keeps its containers in a file and treats them as Docker
 * does with `restart: unless-stopped`: a container stopped by hand (docker stop, docker compose stop) stays stopped when
 * the daemon starts again, every other one runs again. Compose's `up` starts the service's stopped containers, makes
 * the missing ones and removes those beyond the count, whichever release made them, as Compose does.
 *
 * Files in its folder: state.json (services, containers), docker.log (every call), stdin.log (what a container's
 * script was given), and the switches a test writes: `docker-off`, `edge-fails`, `env-lock` (the operations address's
 * answer), `refuse-<service>` (its containers do not start) and `sick-<service>` (they start and stay unhealthy).
 *
 * For a restore it also plays the bucket (`listing`: the lines of `aws s3 ls`; `bucket-off`: it cannot be read), the
 * copies in it and MongoDB's own tools, and writes what was done to the data, in order, to events.log. `fails` names,
 * one a line, the events that fail (`read the copy`, `replaced the data`, …).
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
const has = (name) => fs.existsSync(path.join(dir, name));
const file = path.join(dir, 'state.json');
fs.appendFileSync(path.join(dir, 'docker.log'), 'docker ' + args.join(' ') + '\\n');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const out = (lines) => { if (lines.length) process.stdout.write(lines.join('\\n') + '\\n'); };
const live = (c) => c.state === 'running';
const start = (c) => {
	if (has('refuse-' + c.service)) return false;
	Object.assign(c, { state: 'running', byHand: false });
	return true;
};
const stop = (c) => Object.assign(c, { state: 'exited', byHand: true });
const find = (id) => state.containers.find((c) => c.id === id || c.name === id);
const input = () => { fs.appendFileSync(path.join(dir, 'stdin.log'), fs.readFileSync(0, 'utf8') + '\\n--\\n'); };
const label = (c, name) => ({
	'com.docker.compose.project': c.project,
	'com.docker.compose.service': c.service,
	'com.docker.compose.container-number': String(c.number),
	'com.docker.compose.oneoff': c.oneoff ? 'True' : 'False',
	'com.docker.compose.project.working_dir': c.folder,
})[name];
const render = (format, c) => format
	.replace(/\\{\\{if \\.State\\.Health\\}\\}.*\\{\\{end\\}\\}/, () => live(c) ? (has('sick-' + c.service) ? 'unhealthy' : 'healthy') : c.state)
	.replace(/\\{\\{(?:index \\.Config\\.Labels|\\.Label) "([^"]+)"\\}\\}/g, (_, name) => label(c, name))
	.replace('{{.State.Running}}', String(live(c)))
	.replace('{{.Names}}', c.name).replace('{{.Name}}', '/' + c.name).replace('{{.ID}}', c.id).replace('{{.State}}', c.state);

const did = (event) => {
	fs.appendFileSync(path.join(dir, 'events.log'), event + '\\n');
	if (has('fails') && fs.readFileSync(path.join(dir, 'fails'), 'utf8').split('\\n').some((f) => f && event.startsWith(f))) process.exit(1);
};
/** What a script does in the tools container, the database's or an API's, by the commands in it; false for any other. */
const plays = (words) => {
	const script = words.join(' ');
	const last = words.at(-1);
	if (script.includes('aws s3 ls')) {
		if (has('bucket-off')) process.exit(1);
		if (has('listing')) process.stdout.write(fs.readFileSync(path.join(dir, 'listing'), 'utf8'));
	} else if (script.includes('age -d')) {
		const identity = fs.readFileSync(0, 'utf8').trim();
		did('downloaded ' + last + ' with ' + identity);
		process.stdout.write('ARCHIVE-OF-' + last);
	} else if (script.includes('age -r')) did('uploaded ' + last + ' <- ' + fs.readFileSync(0, 'utf8'));
	else if (script.includes('aws s3 cp -')) did('marked ' + words.at(-2));
	else if (script.includes('mongodump')) { did('saved the data'); process.stdout.write('DUMP'); }
	else if (script.includes('mongorestore')) {
		const given = fs.readFileSync(0, 'utf8');
		const members = words.find((w) => w.startsWith('MEMBERS=')).slice(8);
		if (script.includes('--dryRun')) { did('looked into the copy'); console.log(has('copy-holds') ? fs.readFileSync(path.join(dir, 'copy-holds'), 'utf8') : 'archive prelude \`shop.products\`'); }
		else if (script.includes('--drop')) did('replaced the data of ' + last + (members ? ' on ' + members : '') + ' with ' + given);
		else did('read the copy to its end: ' + given);
	} else if (script.includes('run.js')) {
		const text = fs.readFileSync(0, 'utf8');
		fs.appendFileSync(path.join(dir, 'stdin.log'), text + '\\n--\\n');
		did(script.includes('MODE=prepare') ? 'let the apps in' : text.includes('roles: [] }') ? 'shut the apps out' : text.includes('dropDatabase') ? 'emptied the database' : 'asked the database');
	} else if (script.includes('release-steps.js')) did('ran the release steps ' + last);
	else if (script.includes('rebuild-search-index.js')) did('rebuilt search');
	else return false;
	return true;
};

if (has('docker-off')) process.exit(1);
if (args[0] === 'info') process.exit(0);
if (args[0] === 'compose') {
	const project = args[args.indexOf('--project-name') + 1];
	const folder = args[args.indexOf('--project-directory') + 1];
	let rest = args.slice(args.indexOf('--file') + 2);
	if (rest[0] === '--profile') rest = rest.slice(2);
	const [command, ...words] = rest;
	const mine = (service) => state.containers.filter((c) => c.project === project && c.service === service && !c.oneoff);
	if (command === 'config') out(state.services);
	else if (command === 'ps') out(mine(words.at(-1)).filter((c) => words.includes('--all') || live(c)).map((c) => c.id));
	else if (['exec', 'run'].includes(command) && plays(words)) process.exit(Number(command === 'exec' ? (state.database ?? 0) : 0));
	else if (command === 'stop') { for (const service of words) mine(service).filter(live).forEach(stop); save(); }
	else if (command === 'up') {
		const scales = {};
		const services = [];
		for (let i = 0; i < words.length; i += 1) {
			if (words[i] === '--scale') { const [name, count] = words[(i += 1)].split('='); scales[name] = Number(count); }
			else if (words[i] === '--wait-timeout') i += 1;
			else if (!words[i].startsWith('--')) services.push(words[i]);
		}
		let ok = true;
		for (const service of services) {
			const target = scales[service] ?? 1;
			const now = mine(service).sort((a, b) => a.number - b.number);
			for (const c of now.slice(target)) state.containers.splice(state.containers.indexOf(c), 1);
			for (const c of now.slice(0, target)) if (!live(c) && !start(c)) ok = false;
			for (let n = now.length; n < target; n += 1) {
				const number = Math.max(0, ...mine(service).map((c) => c.number)) + 1;
				const c = { id: service + '-id-' + (state.made = (state.made ?? 0) + 1), name: project + '-' + service + '-' + number, project, service, number, folder, state: 'created', byHand: false };
				state.containers.push(c);
				if (!start(c)) ok = false;
			}
		}
		save();
		process.exit(ok ? 0 : 1);
	} else if (command === 'exec') {
		if (words.includes('mongo')) { input(); process.exit(Number(state.database ?? 0)); }
	} else if (command === 'run') {
		if (words.includes('curl')) { input(); process.stdout.write(has('env-lock') ? fs.readFileSync(path.join(dir, 'env-lock'), 'utf8') : '\\n000'); }
		else if (words.includes('ops')) { input(); process.exit(has('edge-fails') ? 1 : 0); }
	}
	process.exit(0);
}
if (args[0] === 'ps') {
	const filters = args.flatMap((a, i) => (a === '--filter' ? [args[i + 1]] : []));
	const kept = state.containers.filter((c) => (args.includes('--all') || live(c)) && filters.every((f) => {
		const [kind, name, value] = f.split('=');
		if (kind === 'name') return new RegExp(name).test(c.name);
		return label(c, name) === value;
	}));
	const at = args.indexOf('--format');
	out(kept.map((c) => (at > 0 ? render(args[at + 1], c) : c.id)));
	process.exit(0);
}
if (args[0] === 'inspect') {
	const c = find(args.at(-1));
	if (!c) process.exit(1);
	console.log(render(args[args.indexOf('--format') + 1], c));
	process.exit(0);
}
if (args[0] === 'exec') {
	const words = args.slice(1).filter((a) => !a.startsWith('-'));
	const c = find(words[0]);
	if (plays(words)) process.exit(0);
	if (args.includes('-i')) input();
	process.exit(c && live(c) && !has('sick-' + c.service) ? 0 : 1);
}
if (['start', 'stop', 'restart', 'rm'].includes(args[0])) {
	let ok = true;
	for (const id of args.slice(1).filter((a, i, all) => !a.startsWith('-') && all[i - 1] !== '--time')) {
		const c = find(id);
		if (!c) { ok = false; continue; }
		if (args[0] === 'stop') stop(c);
		else if (args[0] === 'rm') {
			if (live(c) && !args.includes('--force')) ok = false;
			else state.containers.splice(state.containers.indexOf(c), 1);
		} else if (!start(c)) ok = false;
	}
	save();
	process.exit(ok ? 0 : 1);
}
process.exit(0);
`;

/**
 * Installs it as `docker` in <bin>, its state in <dir>: `services` are what the live release's compose file runs here,
 * `copies` how many running containers of each there are, made by the release in <folder>.
 */
export function installDocker({ dir, bin, services, copies = {}, folder, database = 0 }) {
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, 'docker'), SCRIPT);
	chmodSync(join(bin, 'docker'), 0o755);
	const file = join(dir, 'state.json');
	const read = () => JSON.parse(readFileSync(file, 'utf8'));
	const write = (state) => writeFileSync(file, JSON.stringify(state));
	const container = (service, number, more = {}) => ({
		id: `${service}-${number}-${more.folder ? 'other' : 'first'}`,
		name: `saha-textile-${service}-${number}`,
		project: 'saha-textile',
		service,
		number,
		folder,
		state: 'running',
		byHand: false,
		...more,
	});
	write({
		services,
		database,
		containers: services.flatMap((service) =>
			Array.from({ length: copies[service] ?? 1 }, (_, index) => container(service, index + 1)),
		),
	});
	const text = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	return {
		container,
		/** Changes the state as a test needs it. */
		change(edit) {
			const state = read();
			edit(state);
			write(state);
		},
		/** Runs a docker command as a person would. */
		run: (...args) =>
			spawnSync(join(bin, 'docker'), args, { encoding: 'utf8', env: { ...process.env, STAND_IN: dir } }),
		/** The server starts again: the daemon runs every container that nobody had stopped by hand. */
		reboot() {
			const state = read();
			for (const c of state.containers) if (!c.oneoff) c.state = c.byHand ? 'exited' : 'running';
			write(state);
		},
		/** The names (without the project's) of the running containers, of one service or all. */
		running: (service) =>
			read()
				.containers.filter((c) => c.state === 'running' && !c.oneoff && (!service || c.service === service))
				.map((c) => c.name.replace('saha-textile-', ''))
				.sort(),
		containers: () => read().containers,
		log: () => text('docker.log'),
		/** What the containers' scripts were given on standard input. */
		stdin: () => text('stdin.log'),
		/** What was done to the data and the copies, in order. */
		events: () => text('events.log').split('\n').slice(0, -1),
		clearLog: () => writeFileSync(join(dir, 'docker.log'), ''),
	};
}

/** Stand-ins for the other commands a server script runs: root's id, no waiting, and systemd's units kept as files. */
export function installSystem({ dir, bin, units = [] }) {
	mkdirSync(join(dir, 'units'), { recursive: true });
	for (const unit of units) writeFileSync(join(dir, 'units', unit), '');
	const scripts = {
		id: '#!/bin/sh\necho 0\n',
		sleep: '#!/bin/sh\nexit 0\n',
		chown: '#!/bin/sh\nexit 0\n',
		shutdown: '#!/bin/sh\necho "shutdown $*" >>"$STAND_IN/docker.log"\n',
		systemctl: `#!/bin/sh
echo "systemctl $*" >>"$STAND_IN/systemctl.log"
for unit in "$@"; do :; done
case "$1" in
is-enabled) [ -e "$STAND_IN/units/$unit" ] ;;
enable) : >"$STAND_IN/units/$unit" ;;
esac
`,
	};
	for (const [name, script] of Object.entries(scripts)) {
		writeFileSync(join(bin, name), script);
		chmodSync(join(bin, name), 0o755);
	}
}

/**
 * Another change on this server: a process that holds the server's lock as the scripts take it (bin/lib.sh, or
 * receive-release.sh, hold_server), until `kill()`. Killed, it leaves its own number in the file, as a run cut off
 * does. `file` is the script to take it from.
 */
export async function holdServer(file, root) {
	const child = spawn(
		'bash',
		['-c', `source "$1" && hold_server 0 && echo held && exec cat >/dev/null`, 'hold', file],
		{ env: { ...process.env, SAHA_TEXTILE_ROOT: root }, stdio: ['pipe', 'pipe', 'inherit'] },
	);
	await once(child.stdout, 'data');
	return {
		async kill() {
			child.kill('SIGKILL');
			await once(child, 'exit');
		},
	};
}

/** Who holds this server's lock, as its file says: the holder's process number, or nothing once it is given back. */
export const serverLock = (root) =>
	existsSync(join(root, 'change.flock')) ? readFileSync(join(root, 'change.flock'), 'utf8') : '';
