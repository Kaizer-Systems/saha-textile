// First, before the app and its contracts make their schemas: the Content Security Policy allows no eval.
import './zod-jitless';

import { bootstrapApplication } from '@angular/platform-browser';

import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((err: unknown) => console.error(err));
