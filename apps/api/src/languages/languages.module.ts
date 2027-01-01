import { Module } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module';
import { AdminLanguagesController, LanguagesController } from './languages.controller';
import { LanguagesService } from './languages.service';

/**
 * The language list every app reads, and Settings › Languages. The in-memory list itself
 * (`LanguageStore`) lives with the persistence bindings, so every module reads it.
 */
@Module({
	imports: [CatalogModule],
	controllers: [LanguagesController, AdminLanguagesController],
	providers: [LanguagesService],
	exports: [LanguagesService],
})
export class LanguagesModule {}
