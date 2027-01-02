import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { ConsoleStore } from './console-store.js';
import { oneStep } from './one-step.js';

describe('console database', () => {
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
	});

	it('creates an owner-only database and keeps state and audit across restarts', () => {
		const dir = mkdtempSync(join(tmpdir(), 'release-console-db-'));
		process.env['CONSOLE_DATA_DIR'] = dir;
		const store = new ConsoleStore();
		store.update((f) => ({ ...f, workspaces: ['Kaizer Systems'] }));
		store.audit(null, 'pin-set', 'The console PIN was set');
		store.onModuleDestroy();
		expect(statSync(join(dir, 'console.db')).mode & 0o777).toBe(0o600);
		const again = new ConsoleStore();
		expect(again.read().workspaces).toEqual(['Kaizer Systems']);
		expect(again.auditEntries(null).map((e) => e.action)).toEqual(['pin-set']);
		again.onModuleDestroy();
	});

	it('imports an older console.json and audit.jsonl once, renaming them', () => {
		const dir = mkdtempSync(join(tmpdir(), 'release-console-legacy-'));
		process.env['CONSOLE_DATA_DIR'] = dir;
		writeFileSync(
			join(dir, 'console.json'),
			JSON.stringify({
				version: 1,
				workspaces: ['Clients'],
				projects: [],
				pin: null,
				lock: { failures: 0, lockedUntil: null },
			}),
		);
		writeFileSync(
			join(dir, 'audit.jsonl'),
			`${JSON.stringify({ at: '2026-11-10T13:15:45.824Z', projectId: null, action: 'pin-set', detail: 'x' })}\nnot json\n`,
		);
		const store = new ConsoleStore();
		expect(store.read().workspaces).toEqual(['Clients']);
		expect(store.auditEntries(null)).toHaveLength(1);
		expect(existsSync(join(dir, 'console.json.imported'))).toBe(true);
		expect(existsSync(join(dir, 'audit.jsonl'))).toBe(false);
		store.onModuleDestroy();
	});

	it('filters audit entries by project, newest first', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-audit-'));
		const store = new ConsoleStore();
		store.audit('a', 'one', '1');
		store.audit('b', 'two', '2');
		store.audit('a', 'three', '3');
		expect(store.auditEntries('a').map((e) => e.action)).toEqual(['three', 'one']);
		expect(store.auditEntries(null)).toHaveLength(3);
		store.onModuleDestroy();
	});

	it('finds the newest of one action, however many other lines came after it', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-action-'));
		const store = new ConsoleStore();
		store.audit('a', 'freeze', 'older');
		store.audit('b', 'freeze', 'another project');
		store.audit('a', 'freeze', 'newer');
		for (let i = 0; i < 3; i += 1) store.audit('a', 'other', String(i));
		const found = (project: string | null, limit: number) =>
			store.auditEntries(project, limit, 'freeze').map((e) => e.detail);
		expect(found('a', 1)).toEqual(['newer']);
		expect(found('a', 2)).toEqual(['newer', 'older']);
		expect(found(null, 9)).toEqual(['newer', 'another project', 'older']);
		store.onModuleDestroy();
	});
});

describe('what one press saves', () => {
	const folder = () => {
		const dir = mkdtempSync(join(tmpdir(), 'release-console-step-'));
		process.env['CONSOLE_DATA_DIR'] = dir;
		return dir;
	};
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
	});
	const stop = () => {
		throw new Error('stopped');
	};

	it('is kept whole, with its audit line, or not at all', () => {
		folder();
		const store = new ConsoleStore();
		const save = (name: string, then = () => {}) =>
			store.step(() => {
				store.update((f) => ({ ...f, workspaces: [...f.workspaces, name] }));
				store.audit(null, 'workspace', name);
				then();
				return store.read().workspaces;
			});
		const kept = () => [store.read().workspaces, store.auditEntries(null).map((e) => e.detail)];
		expect(save('Kaizer Systems')).toEqual(['Kaizer Systems']);
		// Also the state the store remembers: what a step that was taken back wrote is shown to nobody.
		expect(() => save('Clients', stop)).toThrow('stopped');
		expect(kept()).toEqual([['Kaizer Systems'], ['Kaizer Systems']]);
		// A step inside another is part of it.
		expect(() =>
			store.step(() => {
				save('Clients');
				stop();
			}),
		).toThrow('stopped');
		expect(kept()).toEqual([['Kaizer Systems'], ['Kaizer Systems']]);
		expect(save('Clients')).toEqual(['Kaizer Systems', 'Clients']);
		expect(store.db().isTransaction).toBe(false);
		store.onModuleDestroy();
	});

	it('says what went wrong also when the database ended the step by itself', () => {
		folder();
		const store = new ConsoleStore();
		const full = () => {
			store.db().exec('ROLLBACK');
			throw new Error('the disk is full');
		};
		expect(() => store.step(full)).toThrow('the disk is full');
		expect(oneStep(store.db(), () => 7)).toBe(7);
		store.onModuleDestroy();
	});

	it('checks no PIN inside it, whose wrong tries would be taken back', () => {
		folder();
		const store = new ConsoleStore();
		expect(() => store.apart()).not.toThrow();
		expect(() => store.step(() => store.apart())).toThrow('Check the PIN before the step');
		store.onModuleDestroy();
	});

	it('makes a part’s own tables once, and again when the step that made them was taken back', () => {
		folder();
		const store = new ConsoleStore();
		let made = 0;
		const count = () => {
			const db = store.tables('notes', (d) => {
				made += 1;
				d.exec('CREATE TABLE IF NOT EXISTS notes (text TEXT)');
			});
			return (db.prepare('SELECT count(*) AS n FROM notes').get() as { n: number }).n;
		};
		expect(() =>
			store.step(() => {
				count();
				stop();
			}),
		).toThrow('stopped');
		expect([count(), count(), made]).toEqual([0, 0, 2]);
		store.onModuleDestroy();
		// A database opened again is asked again.
		expect([count(), made]).toEqual([0, 3]);
		store.onModuleDestroy();
	});

	it('leaves a database that cannot come forward as it was, and not locked', () => {
		const dir = folder();
		const old = new DatabaseSync(join(dir, 'console.db'));
		// Version 2 makes `samples` and then `runs`, which is there already.
		old.exec(
			'CREATE TABLE state (id INTEGER PRIMARY KEY, json TEXT); CREATE TABLE audit (id INTEGER); CREATE TABLE runs (id TEXT); PRAGMA user_version = 1;',
		);
		const store = new ConsoleStore();
		expect(() => store.db()).toThrow('runs already exists');
		expect(() => store.db()).toThrow('runs already exists');
		const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
		expect(tables.map((t) => t['name'])).toEqual(['audit', 'runs', 'state']);
		old.exec('DROP TABLE runs');
		old.close();
		store.onModuleDestroy();
	});

	it('takes an older audit file in once, also when it was stopped before the file had its new name', () => {
		const dir = folder();
		const line = (detail: string) =>
			JSON.stringify({ at: '2026-11-10T13:15:45.824Z', projectId: null, action: 'pin-set', detail });
		const file = join(dir, 'audit.jsonl');
		const start = (text: string) => {
			writeFileSync(file, text);
			const store = new ConsoleStore();
			const found = store.auditEntries(null).map((e) => e.detail);
			store.onModuleDestroy();
			return [found, existsSync(file)];
		};
		const both = `${line('first')}\n${line('second')}\n`;
		expect(start(both)).toEqual([['second', 'first'], false]);
		expect(start(both)).toEqual([['second', 'first'], false]);
		expect(start('not json\n')).toEqual([['second', 'first'], false]);
	});
});
