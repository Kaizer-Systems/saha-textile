import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleSession } from './session';

afterEach(() => {
	vi.restoreAllMocks();
	sessionStorage.clear();
	localStorage.clear();
});

describe('whose session a tab has', () => {
	it('stays when the session ends, survives a reload, and is forgotten when they leave', () => {
		const session = new ConsoleSession();
		expect(session.person()).toBeNull();
		session.set('token-1');
		session.belongsTo({ id: 'asha-1', typed: 'asha' });
		session.clear();
		expect(session.token()).toBeNull();
		expect(new ConsoleSession().person()).toEqual({ id: 'asha-1', typed: 'asha' });
		session.leave();
		expect(session.person()).toBeNull();
		expect(new ConsoleSession().person()).toBeNull();
	});

	it('is nobody’s when what the tab kept is not a person', () => {
		for (const kept of ['{"id":1}', '{"id":"asha-1"}', 'not json', '"asha"']) {
			sessionStorage.setItem('release-console-person', kept);
			expect(new ConsoleSession().person()).toBeNull();
		}
	});

	it('keeps the last email or login ID for the next tab', () => {
		expect(new ConsoleSession().lastId()).toBe('');
		new ConsoleSession().keepId('asha');
		expect(new ConsoleSession().lastId()).toBe('asha');
	});
});

describe('where a locked tab returns', () => {
	it('opens the kept place once after unlocking, and the start page otherwise', () => {
		const session = TestBed.inject(ConsoleSession);
		expect(session.take()).toBe('/');
		session.keep('/p/id-1/r/id-1/code?tab=files&path=AGENTS.md');
		expect(session.take()).toBe('/p/id-1/r/id-1/code?tab=files&path=AGENTS.md');
		expect(session.take()).toBe('/');
	});

	it('never returns to the lock screen or to anything but one of its own addresses', () => {
		const session = TestBed.inject(ConsoleSession);
		session.keep('/lock');
		expect(session.take()).toBe('/');
		session.keep('https://example.com/');
		expect(session.take()).toBe('/');
	});

	it('opens the start page when the browser blocks storage', () => {
		const session = TestBed.inject(ConsoleSession);
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		expect(() => session.keep('/p/id-1/overview')).not.toThrow();
		expect(session.take()).toBe('/');
	});
});
