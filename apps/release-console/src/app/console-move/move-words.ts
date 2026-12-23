import type {
	ConsoleModeName,
	ConsoleMoveAddress,
	ConsoleMoveStatus,
	MoveCopyFacts,
} from '@saha-textile/release-console-contracts';

/**
 * The words of Console settings › Where the console runs and its dialogs (move brief D1–D6, P-a..P-d), from the
 * console's own move state. Each console says "this Mac" or "its own server" from where it runs, and names the other.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** A moment in local time: "6 Dec 2026 09:31". */
export function stamp(iso: string): string {
	const d = new Date(iso);
	return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A moment in UTC: "6 Dec 2026 09:30 UTC". */
export function stampUtc(iso: string): string {
	const d = new Date(iso);
	return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/** A moment's local time to the second: "10:42:07". */
export const clock = (iso: string): string => new Date(iso).toTimeString().slice(0, 8);

/** A moment's local time to the minute: "10:02". */
export const minute = (iso: string): string => clock(iso).slice(0, 5);

/** Bytes as whole megabytes: "212 MB". */
export const mb = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;

/** A count with thousands marks: "2,148,310". */
export const count = (n: number): string => n.toLocaleString('en-US');

/** A count and its noun, one or many: "1 part", "9 parts". */
export const many = (n: number, noun: string): string => `${count(n)} ${noun}${n === 1 ? '' : 's'}`;

/** The host of an address: "console.sahatextile.com". */
export const hostOf = (url: string | null): string => (url ? new URL(url).host : 'its address');

/** How each console names itself and the other, from where it runs. */
export interface Sides {
	/** "this Mac" / "its own server": where this console runs. */
	here: string;
	/** "This Mac" / "This server": the card's row about this console once it handed over. */
	hereLabel: string;
	/** "its own server" / "the Mac": where the other console runs. */
	there: string;
	/** "the console on its server" / "the console on the Mac". */
	other: string;
	/** "The console on its server" / "The console on the Mac". */
	otherLabel: string;
	/** "Move to its server…" / "Move to the Mac…". */
	moveTo: string;
	/** "Move the console to its server" / "… to the Mac": D2's title. */
	moveTitle: string;
	/** What starts the address where the copy is brought in (D3's note, D6's last step). */
	start: string;
}

export function sidesOf(runsOn: ConsoleModeName): Sides {
	return runsOn === 'server'
		? {
				here: 'this server',
				hereLabel: 'This server',
				there: 'the Mac',
				other: 'the console on the Mac',
				otherLabel: 'The console on the Mac',
				moveTo: 'Move to the Mac…',
				moveTitle: 'Move the console to the Mac',
				start: 'Deploy tools · start',
			}
		: {
				here: 'this Mac',
				hereLabel: 'This Mac',
				there: 'its own server',
				other: 'the console on its server',
				otherLabel: 'The console on its server',
				moveTo: 'Move to its server…',
				moveTitle: 'Move the console to its server',
				start: 'pnpm console:tunnel start',
			};
}

/** A console named by where it ran: the copy says, or it is just "another console". */
export function consoleOn(runsOn: ConsoleModeName | null): string {
	return runsOn === null ? 'another console' : sidesOf(runsOn === 'mac' ? 'server' : 'mac').other;
}

/**
 * Which console the address reaches, from the console's answer; a page opened at the address itself was served by
 * this console, whatever Access let the console ask.
 */
export function reachOf(address: ConsoleMoveAddress | null, page: string): ConsoleMoveAddress['reaches'] {
	if (!address?.url) return null;
	return page === address.url ? 'here' : address.reaches;
}

/** The address row's words after the host. */
function reachWords(reach: ConsoleMoveAddress['reaches'], sides: Sides): string {
	if (reach === 'here') return `reaches ${sides.here}`;
	if (reach === 'other') return `reaches ${sides.other}`;
	if (reach === 'nobody') return 'answers nobody';
	return 'Cloudflare Access asks for a sign-in, so where it reaches is not known here';
}

/** The latest of the agents' last frames, or null when none has sent one. */
function lastFrame(status: ConsoleMoveStatus): string | null {
	const times = status.agents.flatMap((a) => (a.lastAt ? [a.lastAt] : []));
	return times.length ? (times.sort().at(-1) as string) : null;
}

/** The card's key-value rows, as D1 (holds the data) and D4 (handed over) draw them. */
export function cardRows(
	status: ConsoleMoveStatus,
	address: ConsoleMoveAddress | null,
	page: string,
	today = new Date(),
): [string, string][] {
	const sides = sidesOf(status.runsOn);
	const url = address?.url ?? null;
	if (status.state === 'moved-out') {
		const rows: [string, string][] = [
			['Runs on', url ? `${sides.there} · ${hostOf(url)}` : sides.there],
			[sides.hereLabel, `a copy up to ${stamp(status.since as string)} · takes no frames`],
		];
		if (status.copy)
			rows.push([
				'The copy',
				`${status.copy.id} · ${mb(status.copy.bytes)} · ${many(status.copy.parts, 'part')}`,
			]);
		rows.push(['The agents', `send to ${sides.other}`]);
		return rows;
	}
	// It holds the data since it last took it: the copy it brought in, or taking it back (whichever came last).
	const lastIn = status.lastIn;
	const since = [status.since, lastIn?.at]
		.flatMap((at) => (at ? [at] : []))
		.sort()
		.at(-1);
	const brought = lastIn && lastIn.at === since ? ` · brought in from ${consoleOn(lastIn.fromRunsOn)}` : '';
	const rows: [string, string][] = [
		['Runs on', sides.here],
		['Holds the data', `${since ? `since ${stamp(since)}` : 'since it first started'}${brought}`],
	];
	if (url) rows.push(['Its address', `${hostOf(url)} · ${reachWords(reachOf(address, page), sides)}`]);
	const last = lastFrame(status);
	const n = status.agents.length;
	const when = (iso: string) => (new Date(iso).toDateString() === today.toDateString() ? clock(iso) : stamp(iso));
	rows.push([
		'The agents',
		status.readsFleetFromServer
			? `read from ${sides.other}`
			: n === 0
				? 'none linked yet'
				: `${count(n)} send here · ${last ? `last frame ${when(last)}` : 'no frame yet'}`,
	]);
	const other = address?.other;
	if (other)
		rows.push([
			sides.otherLabel,
			other.state === 'active'
				? 'takes the agents too'
				: `handed its data over${other.since ? ` · ${stamp(other.since)}` : ''}`,
		]);
	else if (status.lastIn) rows.push([sides.otherLabel, 'handed its data over']);
	return rows;
}

/** The card's note under its rows. */
export function cardNote(status: ConsoleMoveStatus): string {
	const sides = sidesOf(status.runsOn);
	return status.state === 'moved-out'
		? `To work on ${sides.here} again, bring in a copy from ${sides.other}: nothing it took meanwhile is missing.`
		: 'One console holds the data and takes the agents’ frames at a time. Moving hands the data to the other; meanwhile each agent keeps its frames on its own disk (7 days), so the other console gets every one.';
}

/** Why Move is dimmed on a Mac that reads Fleet from the server (move brief: what shows when). */
export const FLEET_REASON =
	'This Mac reads Fleet from the console on its server (CONSOLE_FLEET_URL), so it takes no agents itself: Move stays off until those settings are removed.';

/** D4's banner. */
export function bannerWords(status: ConsoleMoveStatus): string {
	const sides = sidesOf(status.runsOn);
	const other = sides.other.charAt(0).toUpperCase() + sides.other.slice(1);
	return `This console handed its data over on ${stamp(status.since as string)} and takes no frames. ${other} holds the data now.`;
}

/** D5's "Holds": "2,148,310 rows · 3 agents · 214 alerts · 1,912 activity lines". */
export function holdsWords(tables: Record<string, number>): string {
	const rows = Object.values(tables).reduce((a, b) => a + b, 0);
	return `${many(rows, 'row')} · ${many(tables['agents'] ?? 0, 'agent')} · ${many(tables['alerts'] ?? 0, 'alert')} · ${many(tables['audit'] ?? 0, 'activity line')}`;
}

/** D5's "Same version": yes, or which two differ and what to do. */
export function versionWords(facts: Pick<MoveCopyFacts, 'version' | 'here'>): string {
	return facts.version === facts.here
		? 'yes'
		: `no (the copy ${facts.version}, this console ${facts.here}): update both to the same release first`;
}
