import { Injectable } from '@angular/core';

/**
 * The confirm tokens the console API gave for cloud changes, by method and path (round 7 December brief, part A). The
 * API client sends a change's token with it, and forgets it once the change went through; a wrong PIN keeps it.
 */
@Injectable({ providedIn: 'root' })
export class CloudTokens {
	private readonly tokens = new Map<string, string>();

	set(method: string, path: string, token: string): void {
		this.tokens.set(`${method} ${path}`, token);
	}
	get(method: string, path: string): string | undefined {
		return this.tokens.get(`${method} ${path}`);
	}
	drop(method: string, path: string): void {
		this.tokens.delete(`${method} ${path}`);
	}
}
