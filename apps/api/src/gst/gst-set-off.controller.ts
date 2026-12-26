import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstDistributionPost, GstPostingsUndo, GstSetOffPost } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstSetOffService } from './gst-set-off.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** Q7 Post the set-off: a GSTR-3B's set-off journal and challan payment (accounts brief G6, Q7). */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@EveryPlaceOnly('act')
@Controller('admin/accounts/gst/returns')
export class GstSetOffController {
	constructor(private readonly setOff: GstSetOffService) {}

	@Post(':id/set-off')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'gstSetOffPost', summary: 'Post a GSTR-3B’s set-off and challan payment' })
	post(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GstSetOffPost)) body: GstSetOffPost,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.setOff.post(id, body, principal);
	}
	@Post(':id/distribute')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'gstIsdDistribute', summary: 'Post an approved GSTR-6’s distribution to each GSTIN' })
	distribute(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GstDistributionPost)) body: GstDistributionPost,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.setOff.distribute(id, body, principal);
	}

	@Post(':id/postings/undo')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'gstPostingsUndo',
		summary: 'Undo a return’s set-off, challan or distribution while the return is not marked filed',
	})
	undo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GstPostingsUndo)) body: GstPostingsUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.setOff.undo(id, body, principal);
	}
}
