import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { mergeApplicationConfig, ApplicationConfig } from '@angular/core';
import { provideServerRendering } from '@angular/platform-server';

import { appConfig } from './app.config';
import { OwnFilesInterceptor } from './core/interceptors/own-files.interceptor';
import { ServerApiTimeoutInterceptor } from './core/interceptors/server-api-timeout.interceptor';
import { provideQueryTransfer, provideServerQueryWait } from './core/query/query-transfer.server';

const serverConfig: ApplicationConfig = {
	providers: [
		provideServerRendering(),
		provideQueryTransfer(),
		provideServerQueryWait(),
		{ provide: HTTP_INTERCEPTORS, useClass: ServerApiTimeoutInterceptor, multi: true },
		// The shop's settings files and dictionaries come from this server's disk, never from its public address.
		{ provide: HTTP_INTERCEPTORS, useClass: OwnFilesInterceptor, multi: true },
	],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
