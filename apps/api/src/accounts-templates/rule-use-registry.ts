import { Injectable } from '@nestjs/common';
import type { RuleUse, RuleUseSource } from '@saha-textile/core-domain';

/**
 * F-01: where a newer version of a rule set finds the documents that read it. Each area that keeps a `RuleEntryRef` on
 * its documents (TDS deductions, GST returns, count records…) registers a source once, in its own module's
 * `onModuleInit`: `registry.register({ usesOf: (setCode, span) => … })`. The impact of a version then asks every source;
 * nothing here knows an area's documents.
 */
@Injectable()
export class RuleUseRegistry {
	private readonly sources: RuleUseSource[] = [];

	register(source: RuleUseSource): void {
		this.sources.push(source);
	}

	/** Every registered area's documents that read the rule set within the span of days. */
	async usesOf(setCode: string, span: { from: string; to: string | null }): Promise<RuleUse[]> {
		const found = await Promise.all(this.sources.map((source) => source.usesOf(setCode, span)));
		return found.flat();
	}
}
