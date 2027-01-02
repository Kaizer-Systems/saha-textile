import { Module } from '@nestjs/common';

import { FileImportRounds } from './file-import-rounds';
import { FileImportsController } from './file-imports.controller';
import { FileImportsService } from './file-imports.service';

/** Files of any size that are brought in: what is common to every kind (`docs/backend/file-imports.md`). */
@Module({
	controllers: [FileImportsController],
	providers: [FileImportsService, FileImportRounds],
	exports: [FileImportsService],
})
export class FileImportsModule {}
