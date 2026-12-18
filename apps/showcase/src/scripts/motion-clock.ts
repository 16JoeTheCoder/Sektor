/**
 * Unified single-clock motion controller (`apps/showcase` ONLY).
 * Synchronizes Lenis (`autoRaf: false`) onto GSAP 3.15 + ScrollTrigger.
 * Hard bypass under `prefers-reduced-motion: reduce`: elements render immediately at opacity 1.
 */
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

let initialized = false;

export function initMotionClock(): void {
	if (initialized || typeof window === "undefined") return;
	initialized = true;

	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	if (reduced) {
		document.querySelectorAll<HTMLElement>("[data-reveal]").forEach((el) => {
			el.style.opacity = "1";
			el.style.transform = "none";
		});
		return;
	}

	gsap.registerPlugin(ScrollTrigger);

	const lenis = new Lenis({
		autoRaf: false,
		duration: 1.05,
		easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
		smoothWheel: true,
	});

	lenis.on("scroll", ScrollTrigger.update);
	gsap.ticker.add((time) => {
		lenis.raf(time * 1000);
	});
	gsap.ticker.lagSmoothing(0);

	// Crisp architectural motion reveals (never hides below-the-fold sections at opacity 0)
	document.querySelectorAll<HTMLElement>("[data-reveal]").forEach((el) => {
		gsap.from(el, {
			y: 14,
			duration: 0.45,
			ease: "power2.out",
			clearProps: "transform",
			scrollTrigger: {
				trigger: el,
				start: "top 92%",
				once: true,
			},
		});
	});

	// Pinned Two-Lane schematic step highlighter on desktop viewports
	const laneRoot = document.querySelector<HTMLElement>("[data-pin-lanes]");
	if (laneRoot && window.innerWidth >= 1024) {
		const steps = laneRoot.querySelectorAll<HTMLElement>("[data-lane-node]");
		if (steps.length > 0) {
			ScrollTrigger.create({
				trigger: laneRoot,
				start: "top 70%",
				end: "bottom 35%",
				onUpdate: (self) => {
					const activeIdx = Math.min(steps.length - 1, Math.floor(self.progress * steps.length));
					steps.forEach((node, idx) => {
						node.setAttribute("data-active", idx === activeIdx ? "true" : "false");
					});
				},
			});
		}
	}
}
