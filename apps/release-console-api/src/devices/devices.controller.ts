import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
	type CreationTicket,
	type Device,
	type DevicesView,
	type PasskeyCheckAnswer,
	type PasskeySignInAnswer,
	type RequestTicket,
	type SignInHint,
	addDeviceSchema,
	addOptionsSchema,
	checkOptionsSchema,
	deviceIdSchema,
	passkeyCheckSchema,
	passkeySignInSchema,
	removeDeviceSchema,
	signInOptionsSchema,
} from '@saha-textile/release-console-contracts';

import { DevicesService } from './devices.service.js';
import { parseBody } from '../common/parse.js';
import { Open, sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];
/** Every route here but the open ones runs behind the session guard, so the session is there and valid. */
const session = (req: Req): string => sessionOf(req) as string;

/** Settings › Devices and alerts (brief D2.8), the lock screen's passkey, and the device check for every change. */
@Controller('api/devices')
export class DevicesController {
	constructor(private readonly devices: DevicesService) {}

	@Get()
	view(@Req() req: Req): DevicesView {
		return this.devices.view(sessionOf(req));
	}

	/** Open: the lock screen asks what it can offer this device before anyone has signed in. */
	@Get('hint/:id')
	@Open()
	hint(@Param('id') id: string): SignInHint {
		return this.devices.hint(parseBody(deviceIdSchema, id));
	}

	@Post('add-options')
	@HttpCode(200)
	addOptions(@Req() req: Req, @Body() body: unknown): CreationTicket {
		return this.devices.addOptions(session(req), parseBody(addOptionsSchema, body).name);
	}

	@Post('add')
	add(@Req() req: Req, @Body() body: unknown): Device {
		return this.devices.add(session(req), parseBody(addDeviceSchema, body));
	}

	@Post(':id/remove')
	@HttpCode(200)
	remove(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): { ok: true } {
		this.devices.remove(session(req), parseBody(deviceIdSchema, id), parseBody(removeDeviceSchema, body).pin);
		return { ok: true };
	}

	@Post(':id/seen')
	@HttpCode(200)
	seen(@Req() req: Req, @Param('id') id: string): { ok: true } {
		this.devices.seen(session(req), parseBody(deviceIdSchema, id));
		return { ok: true };
	}

	@Post('passkey/sign-in-options')
	@Open()
	@HttpCode(200)
	signInOptions(@Body() body: unknown): RequestTicket {
		return this.devices.signInOptions(parseBody(signInOptionsSchema, body ?? {}).device);
	}

	@Post('passkey/sign-in')
	@Open()
	@HttpCode(200)
	signIn(@Body() body: unknown): PasskeySignInAnswer {
		const { ticket, credential } = parseBody(passkeySignInSchema, body);
		return this.devices.signIn(ticket, credential);
	}

	@Post('passkey/check-options')
	@HttpCode(200)
	checkOptions(@Req() req: Req, @Body() body: unknown): RequestTicket {
		return this.devices.checkOptions(session(req), parseBody(checkOptionsSchema, body).device);
	}

	@Post('passkey/check')
	@HttpCode(200)
	check(@Req() req: Req, @Body() body: unknown): PasskeyCheckAnswer {
		const { ticket, credential } = parseBody(passkeyCheckSchema, body);
		return { code: this.devices.check(session(req), ticket, credential) };
	}
}
