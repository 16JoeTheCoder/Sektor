/// <reference types="astro/client" />

declare namespace App {
	interface Locals {
		/** Set by `sektorEdgeMiddleware`: signed branch preview + sticky bandit assignment. */
		sektor?: import("@sektor/plugin/edge").SektorLocals;
	}
}
