import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
	type CreationTicket,
	type Device,
	type DevicesView,
	type PasskeyCheckAnswer,
	type PasskeySignInAnswer,
	type PhonePasskey,
	type RequestTicket,
	type SignInHint,
	addDeviceSchema,
	addOptionsSchema,
	checkOptionsSchema,
	deviceIdSchema,
	deviceSeenSchema,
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

/**
 * The page the request came from: its Origin (every POST, and a GET from another port in development), else its
 * Referer's origin (a GET from the same address). A passkey request is made for that page's address; the browser's
 * own signed answer then has to come from there, so a page that names another address only gets a refusal.
 */
export function pageOrigin(req: Req): string | null {
	const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
	const origin = one(req.headers['origin']);
	if (origin && origin !== 'null') return origin;
	const referer = one(req.headers['referer']);
	if (!referer) return null;
	try {
		return new URL(referer).origin;
	} catch {
		return null;
	}
}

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
	hint(@Req() req: Req, @Param('id') id: string): SignInHint {
		return this.devices.hint(parseBody(deviceIdSchema, id), pageOrigin(req));
	}

	@Post('add-options')
	@HttpCode(200)
	addOptions(@Req() req: Req, @Body() body: unknown): CreationTicket {
		return this.devices.addOptions(session(req), parseBody(addOptionsSchema, body).name, pageOrigin(req));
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
	seen(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): { ok: true } {
		this.devices.seen(session(req), parseBody(deviceIdSchema, id), parseBody(deviceSeenSchema, body).pin);
		return { ok: true };
	}

	@Post('passkey/sign-in-options')
	@Open()
	@HttpCode(200)
	signInOptions(@Req() req: Req, @Body() body: unknown): RequestTicket {
		return this.devices.signInOptions(parseBody(signInOptionsSchema, body ?? {}).device, pageOrigin(req));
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
		return this.devices.checkOptions(session(req), parseBody(checkOptionsSchema, body).device, pageOrigin(req));
	}

	@Post('passkey/check')
	@HttpCode(200)
	check(@Req() req: Req, @Body() body: unknown): PasskeyCheckAnswer {
		const { ticket, credential } = parseBody(passkeyCheckSchema, body);
		return { code: this.devices.check(session(req), ticket, credential) };
	}

	/** Whether one of the person's phones has a passkey at this address (devices brief 2 · C: the line under the PIN boxes). */
	@Get('phone-passkey')
	phonePasskey(@Req() req: Req): PhonePasskey {
		return this.devices.phonePasskey(session(req), pageOrigin(req));
	}

	@Post('passkey/phone-check-options')
	@HttpCode(200)
	phoneCheckOptions(@Req() req: Req): RequestTicket {
		return this.devices.phoneCheckOptions(session(req), pageOrigin(req));
	}

	@Post('passkey/phone-check')
	@HttpCode(200)
	phoneCheck(@Req() req: Req, @Body() body: unknown): PasskeyCheckAnswer {
		const { ticket, credential } = parseBody(passkeyCheckSchema, body);
		return { code: this.devices.phoneCheck(session(req), ticket, credential) };
	}
}
