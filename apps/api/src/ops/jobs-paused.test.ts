import { MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { JobsPausedSetting } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminJobsPausedController } from './admin-jobs-paused.controller';
import { OpsJobsPausedController } from './jobs-paused.controller';
import { JOBS_PAUSED_REREAD_MS, JobsPausedService } from './jobs-paused.service';
import { OpsModule } from './ops.module';
import { ALLOW_WHILE_LOCKED_KEY } from '../auth/session.guard';
import { routeAccess } from '../openapi-access';

const T0 = Date.parse('2026-12-07T10:00:00.000Z');

/** The `ops.jobsPaused` site setting in memory, as both API containers would share it in MongoDB. */
function store(initial: JobsPausedSetting | null = null) {
	let value = initial;
	return {
		get: vi.fn(async () => value),
		set: vi.fn(async (_key: string, next: JobsPausedSetting) => {
			value = next;
		}),
		peek: () => value,
	};
}
const make = (settings = store()) => ({ settings, notice: new JobsPausedService(settings as never) });

describe('the background-jobs-paused notice (round-7 brief part F)', () => {
	it('goes up for a bounded time, is kept in MongoDB, and comes down on resume', async () => {
		const { settings, notice } = make();
		expect(await notice.pause(90, T0)).toEqual({ pausedUntil: '2026-12-07T10:01:30.000Z', secondsLeft: 90 });
		expect(settings.peek()).toEqual({
			pausedUntil: '2026-12-07T10:01:30.000Z',
			changedAt: '2026-12-07T10:00:00.000Z',
		});
		// This API answers from memory right after its own write.
		expect(await notice.read(T0 + 1_500)).toEqual({ pausedUntil: '2026-12-07T10:01:30.000Z', secondsLeft: 89 });
		expect(settings.get).not.toHaveBeenCalled();
		expect(await notice.resume(T0 + 30_000)).toEqual({ pausedUntil: null, secondsLeft: 0 });
		expect(settings.peek()).toEqual({ pausedUntil: null, changedAt: '2026-12-07T10:00:30.000Z' });
		expect(await notice.read(T0 + 31_000)).toEqual({ pausedUntil: null, secondsLeft: 0 });
	});

	it('ends by itself at its until time, even when the clear never comes', async () => {
		const { notice } = make();
		await notice.pause(60, T0);
		expect((await notice.read(T0 + 59_001)).secondsLeft).toBe(1);
		expect(await notice.read(T0 + 60_000)).toEqual({ pausedUntil: null, secondsLeft: 0 });
	});

	it('reaches the other API through MongoDB within a few seconds, and costs one read per few seconds', async () => {
		const shared = store();
		const other = make(shared).notice;
		const here = make(shared).notice;
		expect(await here.read(T0)).toEqual({ pausedUntil: null, secondsLeft: 0 });
		await other.pause(120, T0 + 1_000);
		// Still the reading of T0 until it is a few seconds old.
		expect((await here.read(T0 + JOBS_PAUSED_REREAD_MS - 1)).secondsLeft).toBe(0);
		expect(await here.read(T0 + JOBS_PAUSED_REREAD_MS)).toEqual({
			pausedUntil: '2026-12-07T10:02:01.000Z',
			secondsLeft: 116,
		});
		expect(shared.get).toHaveBeenCalledTimes(2);
		await other.resume(T0 + 20_000);
		expect((await here.read(T0 + 20_000 + JOBS_PAUSED_REREAD_MS)).secondsLeft).toBe(0);
	});

	it('shares one reading among polls that arrive together', async () => {
		const { settings, notice } = make(
			store({ pausedUntil: '2026-12-07T10:01:00.000Z', changedAt: '2026-12-07T10:00:00.000Z' }),
		);
		const [a, b] = await Promise.all([notice.read(T0), notice.read(T0)]);
		expect(a).toEqual(b);
		expect(a.secondsLeft).toBe(60);
		expect(settings.get).toHaveBeenCalledOnce();
	});

	it('keeps what it knew when MongoDB does not answer, and asks again later', async () => {
		const settings = store();
		const { notice } = make(settings);
		settings.get.mockRejectedValueOnce(new Error('down'));
		// Never read yet: nothing to keep, so no banner.
		expect(await notice.read(T0)).toEqual({ pausedUntil: null, secondsLeft: 0 });
		await notice.pause(300, T0 + 1_000);
		settings.get.mockRejectedValueOnce(new Error('down'));
		expect((await notice.read(T0 + 1_000 + JOBS_PAUSED_REREAD_MS)).secondsLeft).toBe(295);
		expect(settings.get).toHaveBeenCalledTimes(2);
	});

	it('never lets a reading that started before its own write undo that write', async () => {
		const settings = store();
		const { notice } = make(settings);
		let answer: (value: null) => void = () => undefined;
		settings.get.mockImplementationOnce(() => new Promise<null>((resolve) => (answer = resolve)));
		const reading = notice.read(T0);
		await notice.pause(60, T0);
		answer(null);
		expect((await reading).secondsLeft).toBe(60);
	});

	it('uses the clock when no time is given', async () => {
		const { notice } = make();
		expect((await notice.pause(600)).secondsLeft).toBe(600);
		expect((await notice.read()).secondsLeft).toBeGreaterThan(590);
		expect((await notice.resume()).secondsLeft).toBe(0);
	});
});

describe('its routes', () => {
	it('lets the console set, clear and read it with the operations key, and any admin read it', async () => {
		const notice = {
			read: vi.fn(async () => ({ pausedUntil: null, secondsLeft: 0 })),
			pause: vi.fn(async (seconds: number) => ({
				pausedUntil: '2026-12-07T10:01:00.000Z',
				secondsLeft: seconds,
			})),
			resume: vi.fn(async () => ({ pausedUntil: null, secondsLeft: 0 })),
		};
		const ops = new OpsJobsPausedController(notice as never);
		expect(await ops.pause({ seconds: 60 })).toEqual({ pausedUntil: '2026-12-07T10:01:00.000Z', secondsLeft: 60 });
		expect(notice.pause).toHaveBeenCalledWith(60);
		expect(await ops.read()).toEqual({ pausedUntil: null, secondsLeft: 0 });
		expect(await ops.resume()).toEqual({ pausedUntil: null, secondsLeft: 0 });
		expect(await new AdminJobsPausedController(notice as never).read()).toEqual({
			pausedUntil: null,
			secondsLeft: 0,
		});
		expect(notice.read).toHaveBeenCalledTimes(2);

		for (const handler of [ops.read, ops.pause, ops.resume])
			expect(routeAccess({ controller: OpsJobsPausedController, handler }, 'put').signIn).toBe('opsKey');
		expect(
			routeAccess(
				{ controller: AdminJobsPausedController, handler: AdminJobsPausedController.prototype.read },
				'get',
			),
		).toEqual({ signIn: 'required', audience: 'admin', permissions: [], roles: [], csrf: false });
		// Locked after 15 idle minutes, the admin still learns the jobs are paused.
		expect(
			new Reflector().getAllAndOverride(ALLOW_WHILE_LOCKED_KEY, [
				AdminJobsPausedController.prototype.read,
				AdminJobsPausedController,
			]),
		).toBe(true);
	});

	it('are served by the operations module', () => {
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, OpsModule)).toEqual(
			expect.arrayContaining([OpsJobsPausedController, AdminJobsPausedController]),
		);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OpsModule)).toContain(JobsPausedService);
	});
});
