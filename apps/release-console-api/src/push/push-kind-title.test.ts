import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PushEvents } from './push-events.js';
import { pushKind } from './push-kinds.js';
import { ConsoleStore } from '../store/console-store.js';

import type { PushService } from './push.service.js';
import type { DevicesStore } from '../devices/devices-store.js';
import type { LayoutsService } from '../layouts/layouts.service.js';
import type { ProjectsService } from '../projects/projects.service.js';

describe('a push kind with its own title word (round-7 brief C-D2, A-P2)', () => {
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
	});

	it('titles a move put back "<Env> · move put back", and the rest "<where> · <level>"', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-kind-title-'));
		const store = new ConsoleStore();
		const push = { broadcast: vi.fn(), onEventAct: vi.fn() };
		const events = new PushEvents(
			store,
			{} as ProjectsService,
			push as unknown as PushService,
			{} as DevicesStore,
			{} as LayoutsService,
		);
		expect(pushKind('move-put-back')).toEqual({
			id: 'move-put-back',
			level: 'critical',
			words: 'a data move put back by its 30-minute watch',
			title: 'move put back',
		});
		const base = { body: 'b', url: '/' };
		events.note({ ...base, id: 'a', kind: 'move-put-back', where: 'Staging' }, 1);
		events.note({ ...base, id: 'b', kind: 'deploy-failed', where: 'Production' }, 1);
		expect(store.db().prepare('SELECT id, title FROM push_events ORDER BY id').all()).toEqual([
			{ id: 'a', title: 'Staging · move put back' },
			{ id: 'b', title: 'Production · critical' },
		]);
	});
});
