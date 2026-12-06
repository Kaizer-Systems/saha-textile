import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
	type LayoutDone,
	type LayoutPlanAnswer,
	type LayoutView,
	type VendorAnswer,
	layoutCopySchema,
	layoutDraftSchema,
	layoutMoveSchema,
	layoutSaveSchema,
	layoutServerKeysSchema,
	layoutServerNameSchema,
	layoutStopSchema,
	type LayoutServerKeysAnswer,
} from '@saha-textile/release-console-contracts';

import { LayoutsService } from './layouts.service.js';
import { parseBody } from '../common/parse.js';
import { sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * Run › Layout (layouts brief 5NGCqfNLH7MksmZhHbceXP, approved 7 Dec 2026): read an environment's layout and plan,
 * plan a rearranged one, save it (device check), Plan only, and Move a part… with its stop, undo and removal, each
 * change after the device check.
 */
@Controller('api/projects/:p/repos/:r/layout/:env')
export class LayoutsController {
	constructor(private readonly layouts: LayoutsService) {}

	@Get()
	view(@Param('p') p: string, @Param('r') r: string, @Param('env') env: string): Promise<VendorAnswer<LayoutView>> {
		return this.layouts.view(p, r, env);
	}

	@Post('plan')
	@HttpCode(200)
	plan(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutPlanAnswer> {
		return this.layouts.plan(p, r, env, parseBody(layoutDraftSchema, body).layout);
	}

	@Post('save')
	@HttpCode(200)
	save(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutDone> {
		return this.layouts.save(sessionOf(req), p, r, env, parseBody(layoutSaveSchema, body));
	}

	/** A new layout server's deploy and host keys into /servers/<server> (Mac only). */
	@Post('server/:server/keys')
	@HttpCode(200)
	serverKeys(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Param('server') server: string,
		@Body() body: unknown,
	): Promise<LayoutServerKeysAnswer> {
		return this.layouts.serverKeys(
			sessionOf(req),
			p,
			r,
			env,
			parseBody(layoutServerNameSchema, server),
			parseBody(layoutServerKeysSchema, body),
		);
	}

	@Post('plan-only')
	@HttpCode(202)
	planOnly(@Param('p') p: string, @Param('r') r: string, @Param('env') env: string): Promise<LayoutDone> {
		return this.layouts.planOnly(p, r, env);
	}

	@Post('move')
	@HttpCode(202)
	move(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutDone> {
		return this.layouts.move(sessionOf(req), p, r, env, parseBody(layoutMoveSchema, body));
	}

	@Post('stop')
	@HttpCode(202)
	stop(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutDone> {
		return this.layouts.stop(sessionOf(req), p, r, env, parseBody(layoutStopSchema, body));
	}

	@Post('undo')
	@HttpCode(202)
	undo(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutDone> {
		return this.layouts.undo(sessionOf(req), p, r, env, parseBody(layoutCopySchema, body));
	}

	@Post('remove-old')
	@HttpCode(202)
	removeOld(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<LayoutDone> {
		return this.layouts.removeOld(sessionOf(req), p, r, env, parseBody(layoutCopySchema, body));
	}
}
