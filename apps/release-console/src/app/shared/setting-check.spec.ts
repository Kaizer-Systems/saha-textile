import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialog } from './confirm-dialog';
import { SETTING_WORDS, SettingsCheck } from './setting-check';
import { ConsoleApi } from '../data/console-api';

/** Owner msg 66: a project setting takes the device check on the console's server only. */

const ASK = { title: 'Link DO read', body: 'Acme uses it.', confirm: 'Link' };

function make(mode: () => Promise<unknown>) {
	const consoleMode = vi.fn(mode);
	const dialog = { ask: vi.fn(async () => true), askCheck: vi.fn(async (): Promise<string | null> => '135790') };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ConsoleApi, useValue: { consoleMode } },
			{ provide: ConfirmDialog, useValue: dialog },
		],
	});
	return { check: TestBed.inject(SettingsCheck), consoleMode, dialog };
}

afterEach(() => vi.restoreAllMocks());

describe('a project setting’s device check', () => {
	it('on the Mac asks nothing, and the yes-or-no questions stay as they were', async () => {
		const t = make(async () => ({ mode: 'mac' }));
		expect(await t.check.check(ASK)).toEqual({});
		expect(t.dialog.askCheck).not.toHaveBeenCalled();
		expect(await t.check.confirm(ASK)).toEqual({});
		expect(t.dialog.ask).toHaveBeenCalledWith(ASK);
		t.dialog.ask.mockResolvedValueOnce(false);
		expect(await t.check.confirm(ASK)).toBeNull();
		// The mode is read once a minute, not for every question.
		expect(t.consoleMode).toHaveBeenCalledTimes(1);
	});

	it('on the console’s server asks the device check in the same question, and says why', async () => {
		const t = make(async () => ({ mode: 'server' }));
		expect(await t.check.check(ASK)).toEqual({ pin: '135790' });
		expect(t.dialog.askCheck).toHaveBeenCalledWith({ ...ASK, body: `Acme uses it. ${SETTING_WORDS}` });
		expect(await t.check.confirm({ ...ASK, body: '' })).toEqual({ pin: '135790' });
		expect(t.dialog.askCheck).toHaveBeenLastCalledWith({ ...ASK, body: SETTING_WORDS });
		t.dialog.askCheck.mockResolvedValueOnce(null);
		expect(await t.check.check(ASK)).toBeNull();
		expect(t.dialog.ask).not.toHaveBeenCalled();
	});

	it('reads the mode again after a minute, and asks nothing when it cannot be read (the API then refuses)', async () => {
		const t = make(async () => Promise.reject(new Error('offline')));
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		expect(await t.check.check(ASK)).toEqual({});
		t.consoleMode.mockResolvedValueOnce({ mode: 'server' });
		expect(await t.check.check(ASK)).toEqual({});
		vi.spyOn(Date, 'now').mockReturnValue(now + 60_001);
		expect(await t.check.check(ASK)).toEqual({ pin: '135790' });
		expect(t.consoleMode).toHaveBeenCalledTimes(2);
	});
});
