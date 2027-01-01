import { Body, Controller, Get, Header, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	FileImportAnswer,
	FileImportBringIn,
	FileImportColumns,
	FileImportPartsAsked,
	FileImportRowsQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AtPlace, NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { FileImportsService } from './file-imports.service';

/**
 * A file that is brought in, of any kind and any size. It is begun at the route of the record it is for; from then on
 * these routes serve every kind. A kind's permission stands in the list below, and the service asks for the kind's own.
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@RequirePermissions(['expense_bill.create'])
@Controller('admin/file-imports')
export class FileImportsController {
	constructor(private readonly files: FileImportsService) {}

	@NotPlaceBound('What the bell tells somebody about the files they began themselves, wherever their records belong')
	@Get()
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'listFileImportsToTell',
		summary: 'Your files that wait for you, have stopped or ended within the last day',
	})
	toTell(@Principal() principal: AuthenticatedPrincipal) {
		return this.files.toTell(principal);
	}

	@AtPlace('fileImport', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'getFileImport', summary: 'How a file that is brought in stands' })
	view(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.files.view(id, principal);
	}

	@AtPlace('fileImport', 'see')
	@Get(':id/rows')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'listFileImportRows',
		summary: 'Its rows with a mark, those that need an answer first',
	})
	rows(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(FileImportRowsQuery)) query: FileImportRowsQuery,
		@Principal() principal: AuthenticatedPrincipal,
	) {
		return this.files.listed(id, query, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/parts')
	@HttpCode(200)
	@ApiOperation({ operationId: 'signFileImportParts', summary: 'Signed addresses for the next parts of the file' })
	parts(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(FileImportPartsAsked)) { numbers }: FileImportPartsAsked,
		@Principal() principal: AuthenticatedPrincipal,
	) {
		return this.files.parts(id, numbers, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/file-finished')
	@HttpCode(200)
	@ApiOperation({ operationId: 'finishFileImportUpload', summary: 'All of the file has arrived: read it' })
	fileFinished(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.files.fileFinished(id, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/columns')
	@HttpCode(200)
	@ApiOperation({ operationId: 'pickFileImportColumns', summary: 'Which heading holds what' })
	columns(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(FileImportColumns)) { columns }: FileImportColumns,
		@Principal() principal: AuthenticatedPrincipal,
	) {
		return this.files.pickColumns(id, columns, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/rows/:row/answer')
	@HttpCode(200)
	@ApiOperation({ operationId: 'answerFileImportRow', summary: 'What a row that needs an answer is to be' })
	answer(
		@Param('id') id: string,
		@Param('row', ParseIntPipe) row: number,
		@Body(new ZodValidationPipe(FileImportAnswer)) { says }: FileImportAnswer,
		@Principal() principal: AuthenticatedPrincipal,
	) {
		return this.files.answer(id, row, says, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/bring-in')
	@HttpCode(200)
	@ApiOperation({ operationId: 'bringInFile', summary: 'Bring its rows in, or try the last step again' })
	bringIn(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(FileImportBringIn)) { choices }: FileImportBringIn,
		@Principal() principal: AuthenticatedPrincipal,
	) {
		return this.files.bringIn(id, choices, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/choose-again')
	@HttpCode(200)
	@ApiOperation({ operationId: 'chooseFileImportAgain', summary: 'Back to the choices after a refused last step' })
	chooseAgain(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.files.chooseAgain(id, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/give-up')
	@HttpCode(200)
	@ApiOperation({ operationId: 'giveUpFileImport', summary: 'Give it up: everything it wrote is taken away' })
	giveUp(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.files.giveUp(id, principal);
	}

	@AtPlace('fileImport', 'act')
	@Post(':id/undo')
	@HttpCode(200)
	@ApiOperation({ operationId: 'undoFileImport', summary: 'Take back a file that was brought in' })
	undo(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.files.undo(id, principal);
	}
}
