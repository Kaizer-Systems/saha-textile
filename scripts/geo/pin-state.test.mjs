import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { PIN_STATE_FIXES, choosePinStates, readPinStateFixes } from './pin-state.mjs';

/** Audit F-14 / audit 2 A-01: the State of a PIN from all its post offices, its slice and the hand-checked fixes. */
const STATES = [
	{ code: 'TR', gstStateCode: '16' },
	{ code: 'TG', gstStateCode: '36' },
	{ code: 'KL', gstStateCode: '32' },
	{ code: 'PY', gstStateCode: '34' },
	{ code: 'WB', gstStateCode: '19' },
	{ code: 'XX', gstStateCode: null },
];
const office = (subdivisionCode, district = '') => ({ subdivisionCode, district });
const choose = (rows, fixes = {}) => choosePinStates(new Map(Object.entries(rows)), STATES, fixes);

test('a stray office row no longer decides the State: most offices win', () => {
	const { pins } = choose({
		799001: [office('TG', 'Nirmal'), office('TR', 'West Tripura'), office('TR', 'West Tripura')],
		799002: [office('TR', 'West Tripura')],
	});
	assert.deepEqual(pins['799001'], {
		city: 'West Tripura',
		district: 'West Tripura',
		subdivisionCode: 'TR',
		gstStateCode: '16',
	});
});

test('a tie goes to the State most PINs of the slice have', () => {
	const { pins } = choose({
		799001: [office('TG', 'Nirmal'), office('TR', 'West Tripura')],
		799002: [office('TR')],
		799003: [office('TR')],
	});
	assert.equal(pins['799001'].subdivisionCode, 'TR');
});

test('a PIN alone in its State takes the slice’s State when one of its offices names it', () => {
	// Two offices say Telangana, one Tripura: Telangana is its majority, but no other 799 PIN is in Telangana.
	const { pins, outliers } = choose({
		799001: [office('TG', 'Nirmal'), office('TG', 'Nirmal'), office('TR', 'West Tripura')],
		799002: [office('TR')],
		799003: [office('TR')],
	});
	assert.equal(pins['799001'].subdivisionCode, 'TR');
	assert.equal(pins['799001'].district, 'West Tripura');
	assert.deepEqual(outliers, []);
});

test('a real enclave keeps its own State and is listed for a person to check', () => {
	const { pins, outliers } = choose({
		673310: [office('PY', 'Mahe')],
		673311: [office('KL', 'Kannur')],
		673312: [office('KL', 'Kannur')],
	});
	assert.equal(pins['673310'].subdivisionCode, 'PY');
	assert.equal(pins['673310'].gstStateCode, '34');
	assert.deepEqual(outliers, ['673310']);
});

test('the hand-checked fixes have the last word, with no district from another State', () => {
	const { pins, fixed, outliers } = choose(
		{
			799001: [office('TG', 'Nirmal')],
			799002: [office('TR')],
			799003: [office('TR')],
		},
		{ 799001: 'TR', 799002: 'TR' },
	);
	assert.deepEqual(pins['799001'], { city: null, district: null, subdivisionCode: 'TR', gstStateCode: '16' });
	// A fix that agrees changes nothing and is not reported.
	assert.deepEqual(fixed, ['799001']);
	assert.deepEqual(outliers, ['799001']);
	assert.equal(PIN_STATE_FIXES['799001'], 'TR');
	assert.ok(Object.isFrozen(PIN_STATE_FIXES));
});

test('offices that name no State leave it empty, keeping the first district; a State with no GST code has none', () => {
	const { pins } = choose({
		900099: [office(null), office(null, 'Army Post')],
		110001: [office('XX', 'Somewhere')],
		110002: [office('WB')],
	});
	assert.deepEqual(pins['900099'], {
		city: 'Army Post',
		district: 'Army Post',
		subdivisionCode: null,
		gstStateCode: null,
	});
	assert.equal(pins['110001'].gstStateCode, null);
	assert.equal(pins['110002'].gstStateCode, '19');
});

test('the default fixes are the published list', () => {
	const { pins } = choosePinStates(new Map([['799001', [office('TG', 'Nirmal')]]]), STATES);
	assert.equal(pins['799001'].subdivisionCode, 'TR');
});

test('the fixes are data read from a reviewed file, never constants (owner lock, 12 Dec 2026)', () => {
	const folder = mkdtempSync(join(tmpdir(), 'pin-fixes-'));
	try {
		const file = join(folder, 'fixes.json');
		writeFileSync(
			file,
			JSON.stringify({ fixes: [{ pin: '799001', subdivisionCode: 'TR', why: 'test', checkedOn: '2026-12-12' }] }),
		);
		assert.deepEqual(readPinStateFixes(file), { 799001: 'TR' });
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});
