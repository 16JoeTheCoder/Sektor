import type { Props } from "./schema";

export const defaults: Props = {
	heading: "What delta edits save you",
	intro: "Full-page rewrites resend every section. Sektor sends only the RFC 6902 delta.",
	pagesPerMonth: 120,
	editsPerPage: 6,
	naiveTokensPerEdit: 18_000,
	sektorTokensPerEdit: 1_400,
	usdPerMillionTokens: 3,
};
