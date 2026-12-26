/**
 * A stand-in for what keeps a server's clock, for the server scripts' tests: chrony (chronyd, chronyc), systemd's
 * systemctl and timedatectl, and apt-get, whose chrony package starts chrony as Ubuntu's does. No clock is read or set.
 *
 * Files in its folder: `on/<unit>` and `enabled/<unit>` (what runs, and what starts with the server), `says` (chronyc's
 * answers, one a line: each is given once and the last one stays), `zone`, `calls.log` (every call, in order) and
 * `refuse` (one start of a call a line: those calls fail).
 */
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/** The system's own commands the clock's lines use: the only ones besides the stand-ins, so a real chrony is not found. */
const COMMANDS = ['awk', 'cat', 'chmod', 'cmp', 'date', 'dirname', 'env', 'install', 'mkdir', 'mv', 'sed', 'tail'];

/** One answer of `chronyc -c tracking`: the offset in milliseconds, positive when the clock is slow. */
export const tracking = (ms, { stratum = 3, leap = 'Normal' } = {}) =>
	`B97DBE79,185.125.190.121,${stratum},1798253689.806370419,${(ms / 1000).toFixed(9)},0.000001,0.000020,-12.345,0.001,0.010,0.000300,0.000150,64.2,${leap}`;
/** What a real chrony 4.8 answers before a time server has answered it: an offset of 0, which says nothing. */
export const UNSYNCED =
	'00000000,,0,0.000000000,0.000000000,0.000000000,0.000000000,0.000,0.000,0.000,1.000000000,1.000000000,0.0,Not synchronised';

const SCRIPTS = {
	chronyd: 'exit 0',
	chronyc: `[ -e "$C/on/chrony" ] || { echo '506 Cannot talk to daemon'; exit 1; }
[ "$1 $2" = "-c tracking" ] || exit 2
sed -n 1p "$C/says"
[ -z "$(sed -n 2p "$C/says")" ] || { sed 1d "$C/says" >"$C/says.new"; mv "$C/says.new" "$C/says"; }`,
	systemctl: `for unit in "$@"; do :; done
case "$1" in
is-active) [ -e "$C/on/$unit" ] ;;
is-enabled) [ -e "$C/enabled/$unit" ] ;;
enable) : >"$C/enabled/$unit"; [ "$2" != --now ] || : >"$C/on/$unit" ;;
restart) : >"$C/on/$unit" ;;
esac`,
	timedatectl: 'cat "$C/zone"',
	sleep: 'exit 0',
	'apt-get': `case "$*" in
*" install "*) for name in chronyd chronyc; do cat "$C/package/$name" >"$C/../bin/$name"; chmod 0755 "$C/../bin/$name"; done
	: >"$C/on/chrony"; : >"$C/enabled/chrony" ;;
esac`,
};
const script = (name) => `#!/bin/sh
C='@@'
echo "${name} $*" >>"$C/calls.log"
while read -r refused; do case "${name} $*" in "$refused"*) exit 1 ;; esac; done <"$C/refuse"
${SCRIPTS[name]}
`;

/**
 * Installs it in <dir>/bin, its state in <dir>/clock. `chrony`: `missing` (not installed), `stopped`, or `running`.
 * `systemd` false: a machine systemd does not run. Answers the environment that sends the clock's lines there.
 */
export function installClock({ dir, chrony = 'running', says = [tracking(0.2)], zone = 'Etc/UTC', systemd = true }) {
	const bin = join(dir, 'bin');
	const state = join(dir, 'clock');
	for (const folder of [bin, 'on', 'enabled', 'package'].map((name) => (name === bin ? bin : join(state, name))))
		mkdirSync(folder, { recursive: true });
	for (const name of Object.keys(SCRIPTS)) {
		const file = join(name.startsWith('chrony') ? join(state, 'package') : bin, name);
		writeFileSync(file, script(name).replace('@@', state));
		chmodSync(file, 0o755);
		if (name.startsWith('chrony') && chrony !== 'missing') copyFileSync(file, join(bin, name));
	}
	for (const name of COMMANDS) {
		const real = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
		if (!existsSync(join(bin, name))) symlinkSync(real, join(bin, name));
	}
	writeFileSync(join(state, 'zone'), `${zone}\n`);
	writeFileSync(join(state, 'refuse'), '');
	writeFileSync(join(state, 'calls.log'), '');
	const clock = {
		env: {
			PATH: bin,
			SYSTEMD_RUN: join(dir, 'run'),
			CLOCK_CONF: join(dir, 'chrony', 'conf.d', 'saha-textile.conf'),
			CLOCK_SCRIPT: join(dir, 'sbin', 'clock-status'),
			CLOCK_UNITS: join(dir, 'units'),
			// Long enough for every answer in `says`: a wait here only ends on an answer, never on time (`sleep` does not
			// sleep). With one answer nothing can change, so nothing is waited for.
			CLOCK_FIRST_WAIT: says.length > 1 ? '600' : '0',
			CLOCK_WAIT: says.length > 1 ? '600' : '0',
		},
		/** chronyc's next answers; the last one stays. */
		says: (lines) => writeFileSync(join(state, 'says'), `${lines.join('\n')}\n`),
		/** The calls that fail from now on, by how they start. */
		refuse: (...calls) => writeFileSync(join(state, 'refuse'), calls.map((call) => `${call}\n`).join('')),
		/** Every call since the last look, in order; chronyc's and sleep's own left out. */
		calls() {
			const lines = readFileSync(join(state, 'calls.log'), 'utf8').split('\n').slice(0, -1);
			writeFileSync(join(state, 'calls.log'), '');
			return lines.filter((line) => !/^(chronyc|sleep) /.test(line));
		},
		/** What systemd has switched on, and what of it starts with the server. */
		units: () => ({
			on: readdirSync(join(state, 'on')).sort(),
			enabled: readdirSync(join(state, 'enabled')).sort(),
		}),
		/** What makes a chrony that starts from now on only slew, or null. */
		noStep() {
			const file = join(dir, 'run', 'chrony.service.d', 'no-step.conf');
			if (!existsSync(file)) return null;
			const env = /^\[Service\]\nEnvironmentFile=(.*)\n$/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
			return readFileSync(env, 'utf8');
		},
		read: (path) => readFileSync(join(dir, path), 'utf8'),
		path: (path) => join(dir, path),
	};
	clock.says(says);
	if (systemd) mkdirSync(join(dir, 'run'), { recursive: true });
	if (chrony === 'running') for (const kind of ['on', 'enabled']) writeFileSync(join(state, kind, 'chrony'), '');
	return clock;
}
