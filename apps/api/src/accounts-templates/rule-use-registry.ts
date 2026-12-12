import { Injectable } from '@nestjs/common';
import type { RuleUse, RuleUseSource } from '@saha-textile/core-domain';

/**
 * F-01: where a newer version of a rule set finds the documents that read it. Each area that keeps a `RuleEntryRef` on
 * its documents (TDS deductions, GST returns, count records…) registers a source once, in its own module's
 * `onModuleInit`: `registry.register({ sets: ['RS-TDS'], usesOf: (setCode, span) => … })`, and in
 * `releaseRuleUseSources` (template-installs-release.ts) so the release step sees the same documents. The impact of a
 * version then asks every source; nothing here knows an area's documents.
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

	/**
	 * RI: whether a source reports the documents that read a rule set, so its impact can say "no recorded document"
	 * (a source naming no sets reports every set).
	 */
	covers(setCode: string): boolean {
		return this.sources.some((source) => !source.sets || source.sets.includes(setCode));
	}
}
