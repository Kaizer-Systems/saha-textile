import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import {
	type AccountCode,
	type AccountCodeView,
	type AccountInvite,
	type AccountRow,
	type Me,
	type UnlockAnswer,
	accountCheckSchema,
	accountIdSchema,
	addAccountSchema,
	joinTokenSchema,
	pinSchema,
	savePhotoSchema,
	saveProfileSchema,
} from '@saha-textile/release-console-contracts';

import { AccountsService } from './accounts.service.js';
import { parseBody } from '../common/parse.js';
import { pageOrigin } from '../devices/devices.controller.js';
import { Open, sessionOf } from '../lock/session.guard.js';

import type { FastifyReply } from 'fastify';

type Req = Parameters<typeof sessionOf>[0];
const id = (given: string) => parseBody(accountIdSchema, given);
const token = (given: string) => parseBody(joinTokenSchema, { token: given }).token;

/** Console settings › Accounts, the person's own Profile, and the page a joining code opens (`join`, open). */
@Controller('api/accounts')
export class AccountsController {
	constructor(private readonly accounts: AccountsService) {}

	@Get()
	rows(@Req() req: Req): AccountRow[] {
		return this.accounts.rows(sessionOf(req));
	}

	@Post()
	@HttpCode(200)
	add(@Req() req: Req, @Body() body: unknown): AccountCode {
		return this.accounts.add(sessionOf(req), parseBody(addAccountSchema, body), pageOrigin(req));
	}

	@Post('me')
	@HttpCode(200)
	save(@Req() req: Req, @Body() body: unknown): Me {
		return this.accounts.saveProfile(sessionOf(req), parseBody(saveProfileSchema, body));
	}

	@Post('me/photo')
	@HttpCode(200)
	photo(@Req() req: Req, @Body() body: unknown): Me {
		return this.accounts.savePhoto(sessionOf(req), parseBody(savePhotoSchema, body).image);
	}

	@Post('me/photo/default')
	@HttpCode(200)
	defaultPhoto(@Req() req: Req): Me {
		return this.accounts.defaultPhoto(sessionOf(req));
	}

	@Get('codes/:id')
	code(@Param('id') given: string): AccountCodeView {
		return this.accounts.codeView(id(given));
	}

	@Post('codes/:id/end')
	@HttpCode(200)
	endCode(@Param('id') given: string): { ok: true } {
		this.accounts.endCode(id(given));
		return { ok: true };
	}

	@Post(':id/reset')
	@HttpCode(200)
	reset(@Req() req: Req, @Param('id') given: string, @Body() body: unknown): AccountCode {
		return this.accounts.reset(sessionOf(req), id(given), parseBody(accountCheckSchema, body).pin, pageOrigin(req));
	}

	@Post(':id/remove')
	@HttpCode(200)
	remove(@Req() req: Req, @Param('id') given: string, @Body() body: unknown): { ok: true } {
		this.accounts.remove(sessionOf(req), id(given), parseBody(accountCheckSchema, body).pin);
		return { ok: true };
	}

	/**
	 * Open: the sign-in shows a person's photo before their PIN, and an image tag sends no session. Its address holds two
	 * ids nobody can guess, and a new photo has a new address, so a browser may keep it.
	 */
	@Get(':id/photo/:version')
	@Open()
	picture(@Param('id') given: string, @Param('version') version: string, @Res() reply: FastifyReply): void {
		void reply
			.header('content-type', 'image/jpeg')
			.header('x-content-type-options', 'nosniff')
			.header('cache-control', 'private, max-age=31536000, immutable')
			.send(this.accounts.photo(id(given), id(version)));
	}

	@Get('join/:token')
	@Open()
	invite(@Param('token') given: string): AccountInvite {
		return this.accounts.invite(token(given));
	}

	@Post('join/:token')
	@Open()
	@HttpCode(200)
	join(@Param('token') given: string, @Body() body: unknown): UnlockAnswer {
		return this.accounts.join(token(given), parseBody(pinSchema, body).pin);
	}
}
