/** Types of `race.mjs` (NCOPY-DESIGN §3.3): race N callers of a claim and assert exactly one wins. */
export type RaceResult<T> = { index: number; ok: true; value: T } | { index: number; ok: false; error: unknown };

export interface OneWinnerOptions<T> {
	/** Whether a returned value is a win (default: any truthy value). */
	won?: (value: T) => boolean;
	/** Whether a thrown error is a fair loss (default: MongoDB's duplicate key answer). */
	lost?: (error: unknown) => boolean;
}

export declare function isDuplicateKeyError(error: unknown): boolean;

export declare function raceAtOnce<T>(count: number, call: (index: number) => T | Promise<T>): Promise<RaceResult<T>[]>;

export declare function expectOneWinner<T>(
	count: number,
	call: (index: number) => T | Promise<T>,
	options?: OneWinnerOptions<T>,
): Promise<{ winner: { index: number; ok: true; value: T }; results: RaceResult<T>[] }>;

export declare function expectOnce(read: () => number | Promise<number>, what?: string): Promise<void>;
