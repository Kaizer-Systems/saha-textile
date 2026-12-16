import type { ScalerPart, ScalingPart, ScalingRules } from '@saha-textile/release-console-contracts/scaler';

import { inWindow, minutesIn } from './clock.js';

const MINUTE = 60_000;

/** What one part's figures are at one decision. */
export interface PartFigures {
	/** p95 of upstream time over the last minute, in ms; null without requests. */
	p95Ms: number | null;
	/** Server errors over the last `up.errorsForMin` minutes, in %; null without requests. */
	errorsPct: number | null;
	/** The part's copies' CPU, as a share of one core each, in %. */
	copyCpuPct: number | null;
}

/** The server's figures at one decision. */
export interface ServerFigures {
	cpuPct: number | null;
	cpuPressurePct: number | null;
	/** Jobs waiting in the worker's queues. */
	queueWaiting: number | null;
}

/** A part's last change (status/scale.json). */
export interface LastChange {
	at: number;
	direction: 'up' | 'down';
}

export interface DecisionInput {
	part: ScalerPart;
	rules: ScalingRules;
	settings: ScalingPart;
	running: number;
	figures: PartFigures;
	server: ServerFigures;
	last: LastChange | null;
	busy: boolean;
	/** A request for this part is still with the host helper. */
	pending: boolean;
	/** A sale event starts within `sale.beforeMin` minutes, or runs now. */
	saleNear: boolean;
	now: number;
	/** Since when each line has held without a break (Sustained). */
	sustained: Sustained;
}

export type Alert = { level: 'info' | 'warning' | 'red'; kind: 'server-full' | 'at-max'; text: string };

export interface Decision {
	action: 'up' | 'down' | 'none';
	reason: string;
	alerts: Alert[];
}

/** Whole numbers for people (1,240 ms). */
const n = (value: number) => Math.round(value).toLocaleString('en-IN');

/**
 * Since when each of a part's lines has held without a break: a line counts only once it held for its whole window
 * ("p95 over 1,000 ms for 2 minutes"). One per part, kept between decisions.
 */
export class Sustained {
	private readonly since = new Map<string, number>();

	/** Notes whether `line` holds now; answers how long it has held without a break, in ms (-1 when it does not). */
	hold(line: string, holds: boolean, now: number): number {
		if (!holds) {
			this.since.delete(line);
			return -1;
		}
		const since = this.since.get(line) ?? now;
		this.since.set(line, since);
		return now - since;
	}
}

/** True when the figure is known and over the line (a line the layout does not write never holds). */
const over = (value: number | null, line: number | undefined) => value !== null && line !== undefined && value > line;
/** True when the line is not written, the figure is unknown (no requests is calm) or it is under the line. */
const under = (value: number | null, line: number | undefined) => line === undefined || value === null || value < line;

/**
 * One part's decision (droplet brief item 7), every figure from the layout's scaling block: nothing in the no-change
 * window, while the server is busy, while the last request waits or in the cool-down; back toward the minimum in the
 * quiet hours unless p95 is over the quiet line; up one copy when a line held for its whole window, if the server has
 * room (else "server full"); down one copy when calm for the whole down window and the queue is under its hold line;
 * never past the maximum or under the minimum (the shop's raised to the sale minimum near a sale event).
 */
export function decide(input: DecisionInput): Decision {
	const { rules, settings, running, figures, server, now, sustained } = input;
	const alerts: Alert[] = [];
	const none = (reason: string): Decision => ({ action: 'none', reason, alerts });
	const minutes = minutesIn(new Date(now), rules.quiet.zone);
	const min = input.part === 'shop' && input.saleNear ? Math.max(settings.min, rules.sale.shopMin) : settings.min;
	const up = settings.up;
	const down = settings.down;

	// Each line's run is noted at every decision, so a window counts from when the line first held.
	const upFor = (up.forMin ?? 0) * MINUTE;
	const p95Over = sustained.hold('up-p95', over(figures.p95Ms, up.p95Ms), now);
	const cpuOver = sustained.hold('up-cpu', over(figures.copyCpuPct, up.copyCpuPct), now);
	const errorsOver = sustained.hold('up-errors', over(figures.errorsPct, up.errorsPct), now);
	const quietOver = sustained.hold('quiet-p95', over(figures.p95Ms, rules.quiet.upOverP95Ms), now);
	const calm = sustained.hold(
		'down-calm',
		under(figures.p95Ms, down.p95Ms) &&
			under(server.cpuPct, down.serverCpuPct) &&
			under(figures.copyCpuPct, down.copyCpuPct) &&
			under(server.queueWaiting, rules.guards.queueHold + 1),
		now,
	);
	const upHeld = p95Over >= upFor || cpuOver >= upFor || errorsOver >= (up.errorsForMin ?? 0) * MINUTE;
	const upReason = () =>
		figures.p95Ms !== null && over(figures.p95Ms, up.p95Ms)
			? `p95 ${n(figures.p95Ms)} ms over ${n(up.p95Ms as number)} for ${up.forMin} min`
			: figures.copyCpuPct !== null && over(figures.copyCpuPct, up.copyCpuPct)
				? `copies at ${n(figures.copyCpuPct)} % of a core, over ${up.copyCpuPct} % for ${up.forMin} min`
				: `server errors at ${(figures.errorsPct as number).toFixed(1)} %, over ${up.errorsPct} % for ${up.errorsForMin} min`;
	const atMax = sustained.hold('at-max', upHeld && running >= settings.max, now);
	if (atMax >= rules.alerts.atMaxForMin * MINUTE)
		alerts.push({
			level: 'warning',
			kind: 'at-max',
			text: `${input.part} at its maximum (${settings.max}) for ${rules.alerts.atMaxForMin} min, still over its line`,
		});

	if (settings.mode === 'off') return none('off');
	if (inWindow(minutes, rules.noChange.from, rules.noChange.until))
		return none(`no change between ${rules.noChange.from} and ${rules.noChange.until}`);
	if (input.busy) return none('the server is busy: a deploy, a move, a restart or a scale is running');
	if (input.pending) return none('waiting for the last change');
	if (input.last) {
		const wait = (input.last.direction === 'up' ? rules.timing.afterUpMin : rules.timing.afterDownMin) * MINUTE;
		if (now < input.last.at + wait)
			return none(`cooling down after the last ${input.last.direction === 'up' ? 'copy added' : 'copy removed'}`);
	}

	const room = (): Decision | null => {
		if (
			over(server.cpuPct, rules.guards.serverCpuPct - 1) ||
			over(server.cpuPressurePct, rules.guards.cpuPressurePct - 1)
		) {
			alerts.push({ level: 'warning', kind: 'server-full', text: 'server full: resize it or add a server' });
			return none(
				`no room for another copy: server CPU ${server.cpuPct ?? '?'} %, pressure ${server.cpuPressurePct ?? '?'} %`,
			);
		}
		return null;
	};
	const addOne = (reason: string): Decision => room() ?? { action: 'up', reason, alerts };

	if (running < min)
		return addOne(input.saleNear && min > settings.min ? 'a sale event is near' : 'below its minimum');
	if (inWindow(minutes, rules.quiet.from, rules.quiet.until)) {
		if (quietOver >= upFor && running < settings.max)
			return addOne(`quiet hours, but p95 ${n(figures.p95Ms as number)} ms over ${n(rules.quiet.upOverP95Ms)}`);
		if (running > min) return { action: 'down', reason: 'quiet hours: back to the minimum', alerts };
		return none('quiet hours');
	}
	if (upHeld && running < settings.max) return addOne(upReason());
	if (upHeld) return none(`at its maximum (${settings.max}): ${upReason()}`);
	if (calm >= (down.forMin ?? 0) * MINUTE && running > min)
		return { action: 'down', reason: `calm for ${down.forMin} min`, alerts };
	return none('within its lines');
}
