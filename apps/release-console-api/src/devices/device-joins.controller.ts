import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
	type CreationTicket,
	type JoinCodeAnswer,
	type JoinPublic,
	type JoinStarted,
	type JoinView,
	addOptionsSchema,
	joinApproveSchema,
	joinCodeSchema,
	joinMadeSchema,
	joinTokenSchema,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { DeviceJoins, tidyCode } from './device-joins.js';
import { pageOrigin } from './devices.controller.js';
import { AccountCodes } from '../accounts/account-codes.js';
import { parseBody } from '../common/parse.js';
import { Open, sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];
/** Every route here but the open ones runs behind the session guard, so the session is there and valid. */
const session = (req: Req): string => sessionOf(req) as string;
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'a request id');
const token = (t: string) => parseBody(joinTokenSchema, { token: t }).token;

/**
 * Add another device by QR code (devices brief 2 · A): the signed-in device asks, follows and approves or refuses
 * (`joins`); the new device opens the link, or types the code, and makes its passkey (`join`, open: on its server the
 * whole address is behind Cloudflare Access, so only someone past Cloudflare's own sign-in reaches it). A code typed there
 * may also be an account's: someone new, or a PIN given again.
 */
@Controller('api/devices')
export class DeviceJoinsController {
	constructor(
		private readonly joins: DeviceJoins,
		private readonly codes: AccountCodes,
	) {
		joins.onTooManyWrong(() => codes.endAll());
	}

	@Post('joins')
	@HttpCode(200)
	start(@Req() req: Req): JoinStarted {
		return this.joins.start(session(req), pageOrigin(req));
	}

	@Get('joins/:id')
	view(@Req() req: Req, @Param('id') id: string): JoinView {
		return this.joins.view(session(req), parseBody(idSchema, id));
	}

	@Post('joins/:id/approve')
	@HttpCode(200)
	approve(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): JoinView {
		return this.joins.approve(session(req), parseBody(idSchema, id), parseBody(joinApproveSchema, body).pin);
	}

	@Post('joins/:id/refuse')
	@HttpCode(200)
	refuse(@Req() req: Req, @Param('id') id: string): JoinView {
		return this.joins.refuse(session(req), parseBody(idSchema, id));
	}

	@Get('join/:token')
	@Open()
	visit(@Param('token') t: string): JoinPublic {
		return this.joins.visit(token(t));
	}

	@Post('join/code')
	@Open()
	@HttpCode(200)
	code(@Body() body: unknown): JoinCodeAnswer {
		const { code } = parseBody(joinCodeSchema, body);
		const token = this.codes.tokenOf(tidyCode(code));
		return token ? { token, kind: 'account' } : { token: this.joins.byCode(code).token, kind: 'device' };
	}

	@Post('join/:token/options')
	@Open()
	@HttpCode(200)
	options(@Req() req: Req, @Param('token') t: string, @Body() body: unknown): CreationTicket {
		return this.joins.options(token(t), parseBody(addOptionsSchema, body).name, pageOrigin(req));
	}

	@Post('join/:token/made')
	@Open()
	@HttpCode(200)
	made(@Param('token') t: string, @Body() body: unknown): JoinPublic {
		return this.joins.made(token(t), parseBody(joinMadeSchema, body));
	}
}
