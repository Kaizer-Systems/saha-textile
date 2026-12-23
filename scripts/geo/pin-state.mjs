/**
 * Which State a PIN belongs to (audit F-14, audit 2 A-01). India Post's directory lists every post office a PIN serves,
 * and a stray row can name another State: 799001 (Agartala head office, Tripura) had a Telangana row that came first,
 * and the builder kept the first row, so a buyer in Agartala was refused at checkout. Now:
 *
 * 1. the State most of a PIN's offices name wins; a tie goes to the State most PINs of its 3-digit slice have, then to
 *    the first named;
 * 2. a PIN whose State no other PIN of its slice has takes the slice's State when one of its own offices names it (the
 *    odd row was the stray one); otherwise it keeps its own and is listed for a person to check, because some are real
 *    (Mahe, 673310, is Puducherry inside Kerala's slice);
 * 3. the hand-checked fixes in `pin-state-fixes.json` have the last word.
 *
 * The city and district are the first office's of the chosen State that names one.
 */

import { readFileSync } from 'node:fs';

/**
 * PINs whose State the directory gets wrong, set by hand: data in `pin-state-fixes.json` (each with why and when it was
 * checked), never constants in this file (owner lock, 12 Dec 2026: no hard-coded law or geography values).
 */
export function readPinStateFixes(path = new URL('./pin-state-fixes.json', import.meta.url)) {
	const { fixes } = JSON.parse(readFileSync(path, 'utf8'));
	return Object.freeze(Object.fromEntries(fixes.map((fix) => [fix.pin, fix.subdivisionCode])));
}

export const PIN_STATE_FIXES = readPinStateFixes();

/** The most frequent value, ties to `prefer` when it is among them, then to the first seen. */
function mostCommon(values, prefer = null) {
	const counts = new Map();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	const top = Math.max(0, ...counts.values());
	const tied = [...counts.keys()].filter((value) => counts.get(value) === top);
	return prefer !== null && tied.includes(prefer) ? prefer : (tied[0] ?? null);
}

/**
 * @param {Map<string, Array<{ subdivisionCode: string | null; district: string }>>} rowsByPin every office row per PIN
 *   (a row with no State matched has `subdivisionCode: null`), in the directory's order
 * @param {Array<{ code: string; gstStateCode: string | null }>} states India's States with their GST codes
 * @param {Record<string, string>} fixes PIN → State code, applied last
 * @returns {{ pins: Record<string, { city: string | null; district: string | null; subdivisionCode: string | null;
 *   gstStateCode: string | null }>; outliers: string[]; fixed: string[] }}
 */
export function choosePinStates(rowsByPin, states, fixes = PIN_STATE_FIXES) {
	const gstOf = new Map(states.map((state) => [state.code, state.gstStateCode ?? null]));
	const named = (rows) => rows.map((row) => row.subdivisionCode).filter((code) => code !== null);
	// First pass: each PIN's own majority, to learn what each slice mostly is.
	const own = new Map([...rowsByPin].map(([pin, rows]) => [pin, mostCommon(named(rows))]));
	const slices = new Map();
	for (const [pin, state] of own) {
		if (!state) continue;
		const slice = pin.slice(0, 3);
		slices.set(slice, [...(slices.get(slice) ?? []), state]);
	}
	const pins = {};
	const outliers = [];
	const fixed = [];
	for (const [pin, rows] of rowsByPin) {
		const inSlice = slices.get(pin.slice(0, 3)) ?? [];
		const sliceState = mostCommon(inSlice);
		let state = mostCommon(named(rows), sliceState);
		const alone = state !== null && state !== sliceState && inSlice.filter((other) => other === state).length === 1;
		if (alone && named(rows).includes(sliceState)) state = sliceState;
		else if (alone) outliers.push(pin);
		if (fixes[pin] && fixes[pin] !== state) {
			state = fixes[pin];
			fixed.push(pin);
		}
		const place =
			rows.find((row) => row.district && (state === null || row.subdivisionCode === state))?.district ?? null;
		pins[pin] = {
			city: place,
			district: place,
			subdivisionCode: state,
			gstStateCode: state === null ? null : (gstOf.get(state) ?? null),
		};
	}
	return { pins, outliers: outliers.sort(), fixed: fixed.sort() };
}
