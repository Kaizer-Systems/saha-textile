/** An address refused for these boxes, as the browser gets it: each issue's path as the list of its steps. */
export const refusedAt = (...boxes: [path: string, code: string, params?: object][]) => ({
	status: 400,
	error: {
		error: {
			code: 'validation_failed',
			message: 'Validation failed',
			issues: boxes.map(([path, code, params]) => ({
				path: path.split('.'),
				code,
				message: 'In English',
				...(params ? { params } : {}),
			})),
		},
	},
});
