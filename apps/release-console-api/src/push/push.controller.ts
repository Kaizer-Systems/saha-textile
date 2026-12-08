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
	deviceIdSchema,
	pushActSchema,
	pushModeChangeSchema,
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
		this.devices.setPush(device.id, subscription, mode);
		this.store.audit(null, 'push-on', `Push turned on for ${device.name}`);
		return { ok: true };
	}

	/** All, critical only, or none; the device keeps its push address. */
	@Post('devices/:id/mode')
	@HttpCode(200)
	mode(@Param('id') id: string, @Body() body: unknown): { ok: true } {
		this.devices.setPushMode(this.device(id).id, parseBody(pushModeChangeSchema, body).mode);
		return { ok: true };
	}

	/** Forgets the device's push address (the device also drops it on its side). */
	@Post('devices/:id/off')
	@HttpCode(200)
	off(@Param('id') id: string): { ok: true } {
		const device = this.device(id);
		this.devices.setPush(device.id, null, device.pushMode);
		this.push.forget(device.id);
		return { ok: true };
	}

	/** Names on lock screens: a change to what strangers may read, so it takes the device check. */
	@Post('wording')
	@HttpCode(200)
	wording(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { showNames, pin } = parseBody(pushWordingSchema, body);
		this.lock.confirm(sessionOf(req), pin, showNames ? 'show names on lock screens' : 'hide names on lock screens');
		this.devices.setShowNames(showNames);
		this.store.audit(
			null,
			'push-wording',
			showNames ? 'Lock screens show server and container names' : 'Lock screens use generic wording',
		);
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
		this.devices.setQuiet(off ? { from: '00:00', to: '00:00', timeZone } : { from, to, timeZone });
		this.store.audit(null, 'push-quiet', off ? 'No quiet hours' : `Quiet hours ${from} – ${to} (${timeZone})`);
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
