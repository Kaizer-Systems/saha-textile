import {
	BadRequestException,
	Body,
	Controller,
	ForbiddenException,
	HttpCode,
	NotFoundException,
	Param,
	Post,
	Req,
} from '@nestjs/common';
import {
	type PushMode,
	deviceIdSchema,
	pushActSchema,
	pushModeChangeSchema,
	pushOffSchema,
	pushWordingSchema,
	quietHoursChangeSchema,
	subscribePushSchema,
} from '@saha-textile/release-console-contracts';

import { PushService } from './push.service.js';
import { parseBody } from '../common/parse.js';
import { type DeviceRow, DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { Open, sessionOf } from '../lock/session.guard.js';
import { ConsoleStore } from '../store/console-store.js';

type Req = Parameters<typeof sessionOf>[0];

/** A push choice in the Devices page's words. */
const MODE_WORDS: Record<PushMode, string> = { all: 'all', critical: 'critical only', none: 'none' };

/** Push alerts (brief D5): each device turns its own push on, any device sets what each receives. */
@Controller('api/push')
export class PushController {
	constructor(
		private readonly push: PushService,
		private readonly devices: DevicesStore,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
	) {}

	private device(id: string): DeviceRow {
		const d = this.devices.get(parseBody(deviceIdSchema, id));
		if (!d) throw new NotFoundException('No such device.');
		return d;
	}

	/** Only the device itself can give its push address (the browser asks it for permission). */
	@Post('devices/:id/subscribe')
	@HttpCode(200)
	subscribe(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): { ok: true } {
		const device = this.device(id);
		if (this.lock.deviceOf(sessionOf(req)) !== device.id)
			throw new ForbiddenException('Push is turned on from the device itself.');
		if (!this.push.keys())
			throw new ForbiddenException('Push has no key pair yet: add CONSOLE_PUSH_* to Infisical /tools.');
		const { subscription, mode } = parseBody(subscribePushSchema, body);
		this.store.step(() => {
			this.devices.setPush(device.id, subscription, mode);
			this.store.audit(null, 'push-on', `Push turned on for ${device.name}`);
		});
		return { ok: true };
	}

	/**
	 * Review R5 F12: changing a device's push silences its critical pushes, so it takes the device check, is audited,
	 * and, changed from another device, the device is told first, while its push still reaches it. `save` then gets the
	 * device as it is after that.
	 */
	private async changePush(
		req: Req,
		device: DeviceRow,
		pin: string,
		words: string,
		save: (now: DeviceRow) => void,
	): Promise<void> {
		const session = sessionOf(req);
		this.lock.confirm(session, pin, `${words} for ${device.name}`);
		const from = this.lock.deviceOf(session);
		// Told when the change comes from another device; a device changing its own push is not told of it.
		if (from !== device.id) await this.push.deviceChanged(device, `Push for ${device.name}: ${words}`, from);
		const name = (from && this.devices.get(from)?.name) || 'a browser not listed in Devices';
		this.store.step(() => {
			save(this.device(device.id));
			this.store.audit(null, 'push-changed', `Push for ${device.name}: ${words} · from ${name}`);
		});
	}

	/** All, critical only, or none; the device keeps its push address. */
	@Post('devices/:id/mode')
	@HttpCode(200)
	async mode(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Promise<{ ok: true }> {
		const device = this.device(id);
		const { mode, pin } = parseBody(pushModeChangeSchema, body);
		await this.changePush(req, device, pin, `set to ${MODE_WORDS[mode]}`, ({ id: d }) =>
			this.devices.setPushMode(d, mode),
		);
		return { ok: true };
	}

	/** Forgets the device's push address (the device also drops it on its side). */
	@Post('devices/:id/off')
	@HttpCode(200)
	async off(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Promise<{ ok: true }> {
		const device = this.device(id);
		await this.changePush(req, device, parseBody(pushOffSchema, body).pin, 'turned off', (now) => {
			this.devices.setPush(now.id, null, now.pushMode);
			this.push.forget(now.id);
		});
		return { ok: true };
	}

	/** Names on lock screens: a change to what strangers may read, so it takes the device check. */
	@Post('wording')
	@HttpCode(200)
	wording(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { showNames, pin } = parseBody(pushWordingSchema, body);
		this.lock.confirm(sessionOf(req), pin, showNames ? 'show names on lock screens' : 'hide names on lock screens');
		this.store.step(() => {
			this.devices.setShowNames(showNames);
			this.store.audit(
				null,
				'push-wording',
				showNames ? 'Lock screens show server and container names' : 'Lock screens use generic wording',
			);
		});
		return { ok: true };
	}

	/** Quiet hours for every device (devices brief 2 · B, Q3 A): a change, so it takes the device check. */
	@Post('quiet')
	@HttpCode(200)
	quiet(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { from, to, timeZone, off, pin } = parseBody(quietHoursChangeSchema, body);
		try {
			new Intl.DateTimeFormat('en-GB', { timeZone });
		} catch {
			throw new BadRequestException('That time zone is not known.');
		}
		this.lock.confirm(sessionOf(req), pin, 'change quiet hours');
		this.store.step(() => {
			this.devices.setQuiet(off ? { from: '00:00', to: '00:00', timeZone } : { from, to, timeZone });
			this.store.audit(null, 'push-quiet', off ? 'No quiet hours' : `Quiet hours ${from} – ${to} (${timeZone})`);
		});
		return { ok: true };
	}

	@Post('test')
	@HttpCode(200)
	async test(): Promise<{ sent: number }> {
		return { sent: await this.push.test() };
	}

	/** Open: a notification's Acknowledge or Snooze, sent by the service worker with that push's token. */
	@Post('act')
	@Open()
	@HttpCode(200)
	act(@Body() body: unknown): { ok: true } {
		const { token, action } = parseBody(pushActSchema, body);
		this.push.act(token, action);
		return { ok: true };
	}
}
