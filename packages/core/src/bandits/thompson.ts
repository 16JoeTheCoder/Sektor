/**
 * Dependency-free Thompson Sampling for Bernoulli bandits (CTA / variant tests).
 * Seedable mulberry32 PRNG, Marsaglia-Tsang Gamma sampler, Beta(1 + c, 1 + n - c)
 * posteriors, exploration floor, and deterministic sticky edge bucketing.
 */
import { stableHash } from "../util/json.js";
import type { BanditAllocation, BanditAllocationOptions, BanditVariantStats } from "../pass2/contracts.js";

export const BANDIT_DEFAULTS = {
	draws: 4000,
	seed: 0x5eed,
	minExplorationWeight: 0.05,
	winThreshold: 0.95,
	minSamplePerVariant: 100,
} as const;

/** mulberry32: tiny, fast, well-distributed 32-bit PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Standard normal via Box-Muller. */
export function sampleNormal(random: () => number): number {
	let u = 0;
	while (u === 0) u = random();
	const v = random();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Marsaglia-Tsang Gamma(shape, 1); shapes < 1 use the u^(1/a) boost. */
export function sampleGamma(shape: number, random: () => number): number {
	if (!(shape > 0)) throw new RangeError(`Gamma shape must be > 0 (got ${shape})`);
	if (shape < 1) {
		let u = 0;
		while (u === 0) u = random();
		return sampleGamma(shape + 1, random) * u ** (1 / shape);
	}
	const d = shape - 1 / 3;
	const c = 1 / Math.sqrt(9 * d);
	for (;;) {
		let x: number;
		let v: number;
		do {
			x = sampleNormal(random);
			v = 1 + c * x;
		} while (v <= 0);
		v = v * v * v;
		const u = random();
		if (u < 1 - 0.0331 * x ** 4) return d * v;
		if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
	}
}

export function sampleBeta(alpha: number, beta: number, random: () => number): number {
	const x = sampleGamma(alpha, random);
	const y = sampleGamma(beta, random);
	return x / (x + y);
}

export function posteriorParams(stats: BanditVariantStats): { alpha: number; beta: number } {
	const impressions = Math.max(0, Math.floor(stats.impressions));
	const conversions = Math.min(Math.max(0, Math.floor(stats.conversions)), impressions);
	return { alpha: 1 + conversions, beta: 1 + Math.max(0, impressions - conversions) };
}

function round(value: number, digits = 4): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

/**
 * Monte-Carlo win probabilities -> traffic weights with an exploration floor:
 * w_i = floor + (1 - n·floor) · P(win_i). A winner is recommended only when its win
 * probability clears `winThreshold` AND every variant has `minSamplePerVariant` impressions.
 */
export function computeBanditAllocation(variants: readonly BanditVariantStats[], options: BanditAllocationOptions = {}): BanditAllocation {
	const draws = Math.max(100, Math.floor(options.draws ?? BANDIT_DEFAULTS.draws));
	const floor = Math.max(0, options.minExplorationWeight ?? BANDIT_DEFAULTS.minExplorationWeight);
	const winThreshold = options.winThreshold ?? BANDIT_DEFAULTS.winThreshold;
	const minSamples = options.minSamplePerVariant ?? BANDIT_DEFAULTS.minSamplePerVariant;
	if (variants.length === 0) return { weights: {}, winProbabilities: {}, recommendedWinner: null, posteriorMeans: {}, draws, samplesSatisfied: false };
	const ids = new Set<string>();
	for (const variant of variants) {
		if (ids.has(variant.id)) throw new Error(`Duplicate bandit variant id "${variant.id}"`);
		ids.add(variant.id);
	}
	const random = mulberry32(options.seed ?? BANDIT_DEFAULTS.seed);
	const params = variants.map(posteriorParams);
	const wins = new Array<number>(variants.length).fill(0);
	for (let draw = 0; draw < draws; draw++) {
		let best = 0;
		let bestValue = -1;
		params.forEach((param, index) => {
			const value = sampleBeta(param.alpha, param.beta, random);
			if (value > bestValue) {
				bestValue = value;
				best = index;
			}
		});
		wins[best] = (wins[best] ?? 0) + 1;
	}
	const n = variants.length;
	const effectiveFloor = n * floor >= 1 ? 1 / n : floor;
	const winProbabilities: Record<string, number> = {};
	const weights: Record<string, number> = {};
	const posteriorMeans: Record<string, number> = {};
	variants.forEach((variant, index) => {
		const p = (wins[index] ?? 0) / draws;
		const param = params[index] as { alpha: number; beta: number };
		winProbabilities[variant.id] = round(p);
		weights[variant.id] = round(effectiveFloor + (1 - n * effectiveFloor) * p);
		posteriorMeans[variant.id] = round(param.alpha / (param.alpha + param.beta));
	});
	const samplesSatisfied = variants.every((variant) => variant.impressions >= minSamples);
	let recommendedWinner: string | null = null;
	if (samplesSatisfied && n > 1) {
		for (const variant of variants) {
			if ((winProbabilities[variant.id] ?? 0) >= winThreshold) recommendedWinner = variant.id;
		}
	}
	return { weights, winProbabilities, recommendedWinner, posteriorMeans, draws, samplesSatisfied };
}

/**
 * Deterministic sticky assignment: hash(visitorHash, experimentId) -> u in [0, 1) mapped
 * onto cumulative weights (keys sorted for stability). Same visitor + experiment +
 * weights always yields the same variant.
 */
export function assignStickyVariant(visitorHashHex: string, experimentId: string, weights: Readonly<Record<string, number>>): string {
	const entries = Object.entries(weights)
		.filter(([, weight]) => Number.isFinite(weight) && weight > 0)
		.sort(([a], [b]) => a.localeCompare(b));
	if (entries.length === 0) throw new Error(`Experiment ${experimentId} has no positive weights`);
	const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
	const u = Number.parseInt(stableHash(`${visitorHashHex}:${experimentId}`).slice(0, 8), 16) / 0x100000000;
	let cumulative = 0;
	for (const [id, weight] of entries) {
		cumulative += weight / total;
		if (u < cumulative) return id;
	}
	return (entries[entries.length - 1] as [string, number])[0];
}
