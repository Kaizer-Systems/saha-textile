import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AutomaticEDocPath,
	EDocActivityQuery,
	EDocKeysWrite,
	EDocListQuery,
	EDocSettingsSave,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { EDocsOrderBridge } from './edocs-order-bridge';
import { EDocsService } from './edocs.service';
import { EveryPlaceOnly, NotPlaceBound } from '../locations/place.decorator';

const by = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/** Settings › E-invoice and e-way bill, keys and Test, the lists and the activity log (accounts brief addendum 2). */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@Controller('admin/edocs')
export class EDocsController {
	constructor(
		private readonly edocs: EDocsService,
		private readonly bridge: EDocsOrderBridge,
	) {}

	@NotPlaceBound('e-invoice and e-way bill settings are kept per GST registration, for the whole company')
	@Get('settings')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'edocSettings',
		summary: 'The paths, enabled-from date, threshold and keys (never the secrets)',
	})
	settings() {
		return this.edocs.view();
	}

	@NotPlaceBound('e-invoice and e-way bill settings are kept per GST registration, for the whole company')
	@Put('settings')
	@RequirePermissions('edocs.settings')
	@ApiOperation({
		operationId: 'saveEdocSettings',
		summary: 'Choose the path per document (automatic only after Test passes)',
	})
	async saveSettings(
		@Body(new ZodValidationPipe(EDocSettingsSave)) body: EDocSettingsSave,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const view = await this.edocs.saveSettings(body.settings, body.expectedUpdatedAt, by(principal), principal);
		await this.bridge.changed();
		return view;
	}

	@NotPlaceBound('the portal keys are kept per GST registration, for the whole company')
	@Put('keys')
	@RequirePermissions('edocs.settings')
	@ApiOperation({
		operationId: 'saveEdocKeys',
		summary: 'Save a path’s keys, sealed with EDOC_KEYS_KEY; blank secrets keep the stored ones',
	})
	async saveKeys(
		@Body(new ZodValidationPipe(EDocKeysWrite)) body: EDocKeysWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const view = await this.edocs.saveKeys(body, by(principal));
		await this.bridge.changed();
		return view;
	}

	@NotPlaceBound('the portal keys are kept per GST registration, for the whole company')
	@Delete('keys/:path')
	@RequirePermissions('edocs.settings')
	@ApiOperation({
		operationId: 'removeEdocKeys',
		summary: 'Remove a path’s keys; a document using it goes back to by hand',
	})
	async removeKeys(
		@Param('path', new ZodValidationPipe(AutomaticEDocPath)) path: AutomaticEDocPath,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const view = await this.edocs.removeKeys(path, by(principal));
		await this.bridge.changed();
		return view;
	}

	@NotPlaceBound('tests the portal keys of a GST registration; no document is read')
	@Post('keys/:path/test')
	@HttpCode(200)
	@RequirePermissions('edocs.settings')
	@ApiOperation({ operationId: 'testEdocKeys', summary: 'Sign in with the path’s keys and record the result' })
	async test(
		@Param('path', new ZodValidationPipe(AutomaticEDocPath)) path: AutomaticEDocPath,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const view = await this.edocs.test(path, by(principal));
		await this.bridge.changed();
		return view;
	}

	@EveryPlaceOnly('see')
	@Get('documents')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'edocDocuments',
		summary: 'E-invoices or e-way bills, newest first, with the period and search',
	})
	documents(@Query(new ZodValidationPipe(EDocListQuery)) query: EDocListQuery) {
		return this.edocs.list(query);
	}

	@NotPlaceBound('the log of calls to the government portal, a settings page of the whole company')
	@Get('activity')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('edocs.settings')
	@ApiOperation({ operationId: 'edocActivity', summary: 'Every call and by-hand entry, newest first (no keys)' })
	activity(@Query(new ZodValidationPipe(EDocActivityQuery)) query: EDocActivityQuery) {
		return this.edocs.activity(query.page);
	}
}
