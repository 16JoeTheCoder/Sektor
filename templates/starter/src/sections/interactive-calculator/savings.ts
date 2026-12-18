/** Pure savings math shared by the island, the static table and the admin preview. */
export interface SavingsInput {
	pagesPerMonth: number;
	editsPerPage: number;
	naiveTokensPerEdit: number;
	sektorTokensPerEdit: number;
	usdPerMillionTokens: number;
}

export interface SavingsResult {
	edits: number;
	naiveTokens: number;
	sektorTokens: number;
	savedTokens: number;
	savedUsd: number;
	ratio: number;
}

export function computeSavings(input: SavingsInput): SavingsResult {
	const edits = Math.max(0, input.pagesPerMonth) * Math.max(0, input.editsPerPage);
	const naiveTokens = edits * input.naiveTokensPerEdit;
	const sektorTokens = edits * input.sektorTokensPerEdit;
	const savedTokens = Math.max(0, naiveTokens - sektorTokens);
	return {
		edits,
		naiveTokens,
		sektorTokens,
		savedTokens,
		savedUsd: (savedTokens / 1_000_000) * input.usdPerMillionTokens,
		ratio: sektorTokens === 0 ? 0 : naiveTokens / sektorTokens,
	};
}

export const formatTokens = (value: number): string =>
	value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1_000 ? `${Math.round(value / 1_000)}k` : String(value);

export const formatUsd = (value: number): string => `$${value.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
