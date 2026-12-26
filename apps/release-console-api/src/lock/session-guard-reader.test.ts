import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';

import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { Open, ReaderMay, SessionGuard } from './session.guard.js';

import type { LockService } from './lock.service.js';
import type { AccessCheck } from '../server-mode/access-check.js';
import type { ExecutionContext } from '@nestjs/common';

/** The session guard's one exception for the Mac's Fleet service token, with Nest's own Reflector reading the marks. */

class Routes {
	@ReaderMay()
	agents(): void {}

	projects(): void {}

	@Open()
	health(): void {}
}

const context = (handler: () => void, raw: IncomingMessage, headers: Record<string, string> = {}) =>
	({
		getHandler: () => handler,
		getClass: () => Routes,
		switchToHttp: () => ({ getRequest: () => ({ headers, raw }) }),
	}) as unknown as ExecutionContext;

describe('the session guard and the Mac’s Fleet reads', () => {
	const fromTheMac = new IncomingMessage(new Socket());
	const someoneElse = new IncomingMessage(new Socket());
	const lock = {
		valid: vi.fn((s?: string) => s === 'good'),
		used: vi.fn(),
		whoIs: () => ({ id: 'a', name: 'Asha Sen' }),
	} as unknown as LockService;
	const access = { isReader: vi.fn((raw: IncomingMessage) => raw === fromTheMac) } as unknown as AccessCheck;
	const guard = new SessionGuard(new Reflector(), lock, access);

	it('lets the reader’s request reach a route marked @ReaderMay() without a session', () => {
		expect(guard.canActivate(context(Routes.prototype.agents, fromTheMac))).toBe(true);
	});

	it('still needs a session from anyone else there, and from the reader everywhere else', () => {
		expect(() => guard.canActivate(context(Routes.prototype.agents, someoneElse))).toThrow(
			'The console is locked.',
		);
		expect(() => guard.canActivate(context(Routes.prototype.projects, fromTheMac))).toThrow(
			'The Fleet reader’s token only reads Fleet.',
		);
		expect(
			guard.canActivate(context(Routes.prototype.projects, someoneElse, { 'x-console-session': 'good' })),
		).toBe(true);
		expect(guard.canActivate(context(Routes.prototype.health, someoneElse))).toBe(true);
	});

	it('refuses the reader on an open route, the PIN unlock included, so it cannot lock the owner out (review R5)', () => {
		expect(() => guard.canActivate(context(Routes.prototype.health, fromTheMac))).toThrow(
			expect.objectContaining({ status: 403 }),
		);
		expect(() =>
			guard.canActivate(context(Routes.prototype.projects, fromTheMac, { 'x-console-session': 'good' })),
		).toThrow('The Fleet reader’s token only reads Fleet.');
	});
});
