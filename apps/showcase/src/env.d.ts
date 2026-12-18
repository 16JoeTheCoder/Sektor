/// <reference types="astro/client" />
/// <reference path="../emdash-env.d.ts" />
/// <reference types="@sektor/plugin/virtual-modules" />

declare namespace App {
	interface Locals {
		sektor?: import("@sektor/plugin/edge").SektorLocals;
	}
}
