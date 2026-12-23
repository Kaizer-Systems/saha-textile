/**
 * The layout's `scaling:` block (droplet brief SC3, SC6, SC7; the Scaling › Settings picture): for each part that can
 * run more copies, whether the server's scaler changes its copies by itself (`on`), only writes what it would do
 * (`watch`) or leaves it alone (`off`), between which counts, and on which lines; then the guards, the timing, the
 * quiet hours, the window with no change, sale events and alerts. Every figure is data: this file's defaults below, or
 * what the layout file writes over them, key by key. Nothing in the scaler's code is a line or a window of its own.
 *
 * The deploy writes the resolved block beside each server's release (layout/scaling.json, for the scaler, and
 * layout/scaling.env, for bin/scale.sh's room check); split.mjs.
 */
import { PARTS, copiesOf } from './parts.mjs';

/** The parts whose copies scale by themselves: the app and web parts that run in copies on one server. */
export const SCALED_PARTS = ['shop', 'api', 'admin', 'worker'];
/** What the scaler does with a part. */
export const MODES = ['off', 'watch', 'on'];

/**
 * The lines and windows of item 7 and the Settings picture, used wherever the layout file does not write its own.
 * shop: up when p95 is over 1,000 ms for 2 min or server errors pass 1 % for 1 min; down when p95 is under 400 ms and
 * the server's CPU under 35 % for 15 min. api: up when p95 is over 700 ms or its copies use over 85 % of a core for
 * 2 min; down when p95 is under 250 ms and its copies under 30 % of a core for 15 min. The worker stays one copy and
 * its queue only alerts.
 */
export const SCALING_DEFAULTS = {
	/** Seconds between two decisions. */
	every: 30,
	parts: {
		shop: {
			up: { p95Ms: 1000, forMin: 2, errorsPct: 1, errorsForMin: 1 },
			down: { p95Ms: 400, serverCpuPct: 35, forMin: 15 },
		},
		api: {
			up: { p95Ms: 700, copyCpuPct: 85, forMin: 2 },
			down: { p95Ms: 250, copyCpuPct: 30, forMin: 15 },
		},
		admin: {},
		worker: {},
	},
	/**
	 * No scale up while the server's CPU is over serverCpuPct or tasks wait for a core over cpuPressurePct of the time;
	 * a new copy needs idleCores idle cores and its memory ceiling plus spareMb free; no scale down while more than
	 * queueHold jobs wait; an alert when more than queueAlert wait for queueAlertForMin minutes.
	 */
	guards: {
		serverCpuPct: 85,
		cpuPressurePct: 40,
		idleCores: 1,
		spareMb: 300,
		queueHold: 100,
		queueAlert: 500,
		queueAlertForMin: 5,
	},
	/** Minutes to wait after a scale up, and after a scale down, before the next change; one copy per step. */
	timing: { afterUpMin: 5, afterDownMin: 15 },
	/** Back to the minimum in these hours, scaling up only past upOverP95Ms. */
	quiet: { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 },
	/** No change at all (the backup, the Insights night run, the search check), in the quiet hours' zone. */
	noChange: { from: '02:00', until: '03:30' },
	/** The shop's minimum is raised to shopMin, beforeMin minutes before a sale event starts, until it ends. */
	sale: { shopMin: 3, beforeMin: 30 },
	/** A warning when a part sits at its maximum for this long with its p95 still over its line. */
	alerts: { atMaxForMin: 10 },
};

/**
 * Each environment's modes and maximums where its layout does not write them. Production: on from the first day,
 * the shop and the API between 2 and 3 (owner, SC6: "turn it on since day 1"). Staging and development watch only:
 * the scaler writes what it would do and changes nothing. A part not named here is off.
 * @type {Record<string, Record<string, { mode: string, max: number }>>}
 */
export const SCALING_BY_ENVIRONMENT = {
	production: { shop: { mode: 'on', max: 3 }, api: { mode: 'on', max: 3 } },
	staging: { shop: { mode: 'watch', max: 3 }, api: { mode: 'watch', max: 3 } },
	development: { shop: { mode: 'watch', max: 3 }, api: { mode: 'watch', max: 3 } },
	tools: {},
};

/** The whole numbers each setting takes, from and to (the Release Console's contract keeps the same; a test compares). */
export const SCALING_LINE_RANGES = {
	p95Ms: [50, 60_000],
	forMin: [1, 120],
	errorsPct: [1, 100],
	errorsForMin: [1, 120],
	serverCpuPct: [1, 100],
	copyCpuPct: [1, 100],
};
export const SCALING_GROUP_RANGES = {
	guards: {
		serverCpuPct: [1, 100],
		cpuPressurePct: [1, 100],
		idleCores: [0, 64],
		spareMb: [0, 65_536],
		queueHold: [0, 1_000_000],
		queueAlert: [0, 1_000_000],
		queueAlertForMin: [1, 120],
	},
	timing: { afterUpMin: [1, 240], afterDownMin: [1, 240] },
	sale: { shopMin: [1, 4], beforeMin: [0, 240] },
	alerts: { atMaxForMin: [1, 240] },
};
/** Seconds between two decisions, from and to. */
export const SCALING_EVERY_RANGE = [5, 600];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/**
 * @typedef {{ mode: 'off' | 'watch' | 'on', min: number, max: number, up: Record<string, number>,
 *   down: Record<string, number> }} PartScaling
 * @typedef {{ every: number, parts: Record<string, PartScaling>, guards: Record<string, number>,
 *   timing: Record<string, number>, quiet: { from: string, until: string, zone: string, upOverP95Ms: number },
 *   noChange: { from: string, until: string }, sale: Record<string, number>, alerts: Record<string, number> }} Scaling
 */

/** @param {unknown} value */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} value @param {number[]} range */
const inRange = (value, [min, max]) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

/** A time zone the system knows (Intl), such as Asia/Kolkata. @param {unknown} zone */
export function isTimeZone(zone) {
	if (typeof zone !== 'string' || zone === '') return false;
	try {
		new Intl.DateTimeFormat('en', { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/**
 * Whole-number settings of one group, each within its range, over the group's defaults.
 * @param {unknown} given
 * @param {Record<string, number[]>} keys
 * @param {Record<string, number>} base
 * @param {string} where
 * @param {string[]} problems
 */
function readNumbers(given, keys, base, where, problems) {
	const out = { ...base };
	if (given === undefined) return out;
	if (!isObject(given)) {
		problems.push(`${where} must be written as name: number pairs.`);
		return out;
	}
	for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (given))) {
		const range = keys[key];
		if (!range) problems.push(`${where}: ${key} is not a setting a layout knows.`);
		else if (!inRange(value, range))
			problems.push(`${where}.${key} must be a whole number from ${range[0]} to ${range[1]}.`);
		else out[key] = Number(value);
	}
	return out;
}

/**
 * Times of day (01:30) and other text settings of one group, over its defaults.
 * @param {unknown} given
 * @param {Record<string, string | number>} base
 * @param {string} where
 * @param {string[]} problems
 */
function readWindow(given, base, where, problems) {
	/** @type {Record<string, string | number>} */
	const out = { ...base };
	if (given === undefined) return out;
	if (!isObject(given)) {
		problems.push(`${where} must be written as from: "01:30" and until: "06:30".`);
		return out;
	}
	for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (given))) {
		if (!(key in base)) problems.push(`${where}: ${key} is not a setting a layout knows.`);
		else if (key === 'zone' && !isTimeZone(value))
			problems.push(`${where}.zone must be a time zone such as Asia/Kolkata.`);
		else if (key === 'upOverP95Ms' && !inRange(value, SCALING_LINE_RANGES.p95Ms))
			problems.push(
				`${where}.upOverP95Ms must be a whole number from ${SCALING_LINE_RANGES.p95Ms[0]} to ${SCALING_LINE_RANGES.p95Ms[1]}.`,
			);
		else if ((key === 'from' || key === 'until') && (typeof value !== 'string' || !TIME.test(value)))
			problems.push(`${where}.${key} must be a time of day such as 01:30.`);
		else out[key] = /** @type {string | number} */ (value);
	}
	return out;
}

/**
 * One part's scaling: its mode, its counts (the minimum never below the layout's own count, the maximum within the
 * part's counts) and its lines.
 * @param {string} part
 * @param {unknown} given
 * @param {{ environment: string, copies: Record<string, number> }} context
 * @param {string[]} problems
 * @returns {PartScaling}
 */
function readPart(part, given, { environment, copies }, problems) {
	const where = `scaling.parts.${part}`;
	const standing = copiesOf(copies, part);
	const preset = SCALING_BY_ENVIRONMENT[environment]?.[part];
	const lines = /** @type {{ up?: Record<string, number>, down?: Record<string, number> }} */ (
		SCALING_DEFAULTS.parts[/** @type {keyof typeof SCALING_DEFAULTS.parts} */ (part)]
	);
	/** @type {PartScaling} */
	const out = {
		mode: /** @type {PartScaling['mode']} */ (preset?.mode ?? 'off'),
		min: standing,
		max: Math.max(preset?.max ?? standing, standing),
		up: { ...lines.up },
		down: { ...lines.down },
	};
	if (given === undefined) return out;
	if (!isObject(given)) {
		problems.push(`${where} must be written as mode, min, max, up and down.`);
		return out;
	}
	const counts = PARTS[part].copies.counts;
	const raw = /** @type {Record<string, unknown>} */ (given);
	for (const key of Object.keys(raw)) {
		if (!['mode', 'min', 'max', 'up', 'down'].includes(key))
			problems.push(`${where}: ${key} is not a setting a layout knows.`);
	}
	if (raw.mode !== undefined) {
		if (typeof raw.mode === 'string' && MODES.includes(raw.mode))
			out.mode = /** @type {PartScaling['mode']} */ (raw.mode);
		else problems.push(`${where}.mode must be off, watch or on.`);
	}
	for (const key of /** @type {const} */ (['min', 'max'])) {
		if (raw[key] === undefined) continue;
		if (typeof raw[key] === 'number' && counts.includes(raw[key])) out[key] = raw[key];
		else problems.push(`${where}.${key} must be a whole number from ${counts[0]} to ${counts.at(-1)}.`);
	}
	if (out.min < standing) {
		problems.push(
			`${where}.min (${out.min}) is below the layout's own count (copies: ${standing}): the scaler never goes below it.`,
		);
	}
	if (out.max < out.min) problems.push(`${where}.max (${out.max}) is below its min (${out.min}).`);
	out.up = readNumbers(raw.up, SCALING_LINE_RANGES, out.up, `${where}.up`, problems);
	out.down = readNumbers(raw.down, SCALING_LINE_RANGES, out.down, `${where}.down`, problems);
	return out;
}

/**
 * The layout's scaling, the file's own settings over the defaults (SCALING_DEFAULTS, and the environment's modes and
 * maximums in SCALING_BY_ENVIRONMENT). Every part that can scale has an entry; one that cannot is refused.
 * @param {unknown} given  the file's `scaling:` (undefined when it writes none)
 * @param {{ environment: string, copies: Record<string, number> }} context
 * @param {string[]} problems
 * @returns {Scaling}
 */
export function readScaling(given, context, problems) {
	if (given !== undefined && !isObject(given)) {
		problems.push('scaling must be written as parts, guards, timing, quiet, noChange, sale and alerts.');
		given = undefined;
	}
	const raw = /** @type {Record<string, unknown>} */ (given ?? {});
	const keys = ['every', 'parts', 'guards', 'timing', 'quiet', 'noChange', 'sale', 'alerts'];
	for (const key of Object.keys(raw)) {
		if (!keys.includes(key)) problems.push(`scaling: ${key} is not a setting a layout knows.`);
	}
	let every = SCALING_DEFAULTS.every;
	if (raw.every !== undefined) {
		if (inRange(raw.every, SCALING_EVERY_RANGE)) every = Number(raw.every);
		else problems.push('scaling.every must be a whole number of seconds from 5 to 600.');
	}
	/** @type {Record<string, unknown>} */
	let partsGiven = {};
	if (raw.parts !== undefined) {
		if (isObject(raw.parts)) partsGiven = /** @type {Record<string, unknown>} */ (raw.parts);
		else problems.push('scaling.parts must name each part, such as shop: { mode: on, min: 2, max: 3 }.');
	}
	for (const part of Object.keys(partsGiven)) {
		if (!SCALED_PARTS.includes(part)) {
			problems.push(
				`scaling.parts: ${part} does not scale by itself; the parts that do are ${SCALED_PARTS.join(', ')}.`,
			);
		}
	}
	/** @type {Record<string, PartScaling>} */
	const parts = {};
	for (const part of SCALED_PARTS) parts[part] = readPart(part, partsGiven[part], context, problems);
	return {
		every,
		parts,
		guards: readNumbers(
			raw.guards,
			SCALING_GROUP_RANGES.guards,
			SCALING_DEFAULTS.guards,
			'scaling.guards',
			problems,
		),
		timing: readNumbers(
			raw.timing,
			SCALING_GROUP_RANGES.timing,
			SCALING_DEFAULTS.timing,
			'scaling.timing',
			problems,
		),
		quiet: /** @type {Scaling['quiet']} */ (
			readWindow(raw.quiet, SCALING_DEFAULTS.quiet, 'scaling.quiet', problems)
		),
		noChange: /** @type {Scaling['noChange']} */ (
			readWindow(raw.noChange, SCALING_DEFAULTS.noChange, 'scaling.noChange', problems)
		),
		sale: readNumbers(raw.sale, SCALING_GROUP_RANGES.sale, SCALING_DEFAULTS.sale, 'scaling.sale', problems),
		alerts: readNumbers(
			raw.alerts,
			SCALING_GROUP_RANGES.alerts,
			SCALING_DEFAULTS.alerts,
			'scaling.alerts',
			problems,
		),
	};
}

/** The order a file's `scaling:` settings are written in, whatever order they were read in (the console's too). */
const SCALING_KEYS = ['every', 'parts', 'guards', 'timing', 'sale', 'alerts', 'quiet', 'noChange'];
const PART_KEYS = ['mode', 'min', 'max', 'up', 'down'];
const WINDOW_KEYS = { quiet: ['from', 'until', 'zone', 'upOverP95Ms'], noChange: ['from', 'until'] };

/** `value`'s own keys in `order`, the rest left out. @param {Record<string, unknown>} value @param {string[]} order */
const ordered = (value, order) =>
	Object.fromEntries(order.filter((key) => key in value).map((key) => [key, value[key]]));

/**
 * A valid file's `scaling:` settings in the one order they are written in: the groups, each part, each part's lines and
 * each group's settings in this file's own order, so a file the Release Console saves reads back as it was.
 * @param {Record<string, any>} raw  a `scaling:` block that readScaling took without a problem
 */
export function orderScaling(raw) {
	/** @type {Record<string, unknown>} */
	const out = ordered(raw, SCALING_KEYS);
	if (raw.parts) {
		out.parts = Object.fromEntries(
			SCALED_PARTS.filter((part) => part in raw.parts).map((part) => {
				const setting = ordered(raw.parts[part], PART_KEYS);
				for (const lines of /** @type {const} */ (['up', 'down'])) {
					if (raw.parts[part][lines])
						setting[lines] = ordered(raw.parts[part][lines], Object.keys(SCALING_LINE_RANGES));
				}
				return [part, setting];
			}),
		);
	}
	for (const group of /** @type {(keyof typeof SCALING_GROUP_RANGES)[]} */ (Object.keys(SCALING_GROUP_RANGES))) {
		if (raw[group]) out[group] = ordered(raw[group], Object.keys(SCALING_GROUP_RANGES[group]));
	}
	for (const window of /** @type {(keyof typeof WINDOW_KEYS)[]} */ (Object.keys(WINDOW_KEYS))) {
		if (raw[window]) out[window] = ordered(raw[window], WINDOW_KEYS[window]);
	}
	return out;
}

/**
 * The copies each part may reach: a part the scaler changes by itself (`on`) at its maximum, every other part at the
 * layout's own count. The memory fit counts these, so the server always has room for what the scaler may start.
 * @param {Record<string, number>} copies
 * @param {Scaling} scaling
 */
export function peakCopies(copies, scaling) {
	/** @type {Record<string, number>} */
	const out = { ...copies };
	for (const [part, setting] of Object.entries(scaling.parts)) {
		if (setting.mode === 'on' && setting.max > copiesOf(copies, part)) out[part] = setting.max;
	}
	return out;
}

/** "shop 2 to 3 (on), api 2 to 3 (on)": the parts that scale, for the plan. @param {Scaling} scaling */
export function describeScaling(scaling) {
	const on = Object.entries(scaling.parts).filter(([, setting]) => setting.mode !== 'off');
	if (on.length === 0) return 'off';
	return on
		.map(
			([part, setting]) =>
				`${part} ${setting.min}${setting.max > setting.min ? ` to ${setting.max}` : ''} (${setting.mode})`,
		)
		.join(', ');
}

/**
 * One server's part of the scaling, as its release carries it: the resolved block with only the parts it runs.
 * @param {Scaling} scaling
 * @param {string[]} serverParts
 */
export function serverScaling(scaling, serverParts) {
	return {
		...scaling,
		parts: Object.fromEntries(Object.entries(scaling.parts).filter(([part]) => serverParts.includes(part))),
	};
}
