/**
 * Lazy procedural Blueprint Schematic Canvas (`apps/showcase` ONLY).
 * 1. Renders an instant high-craft isometric SVG blueprint schematic immediately at first paint
 *    (and permanently under `prefers-reduced-motion: reduce` or headless environments without WebGL).
 * 2. Past first paint (`requestIdleCallback`), dynamically imports `three` (zero .glb/texture assets)
 *    to render an interactive isometric architectural sector grid with cobalt (#0047FF) and graphite
 *    (#0B1220) data-routing traces. DPR capped at 1.5; rAF pauses when off-screen or tab hidden.
 */
import { useEffect, useRef, useState } from "react";

export interface BlueprintSchematicCanvasProps {
	briefTokens?: number;
	beaconBytes?: number;
	toolCount?: number;
}

export function BlueprintSchematicCanvas({ briefTokens = 310, beaconBytes = 984, toolCount = 5 }: BlueprintSchematicCanvasProps = {}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const [webglActive, setWebglActive] = useState(false);

	useEffect(() => {
		if (typeof window === "undefined") return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

		let disposed = false;
		let cleanup: (() => void) | undefined;

		const boot = async () => {
			const container = stageRef.current;
			if (!container || disposed) return;

			// Guard WebGL availability cleanly and release probe context immediately
			const probe = document.createElement("canvas");
			const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
			if (!gl) return;
			gl.getExtension("WEBGL_lose_context")?.loseContext();

			const THREE = await import("three");
			if (disposed || !stageRef.current) return;

			const width = Math.max(container.clientWidth, 280);
			const height = Math.max(container.clientHeight, 220);

			const scene = new THREE.Scene();
			const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 100);
			camera.position.set(5.4, 4.9, 6.2);
			camera.lookAt(0, 0.25, 0);

			const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
			renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
			renderer.setSize(width, height);
			renderer.setClearColor(0xf8fafc, 0);
			renderer.domElement.style.position = "absolute";
			renderer.domElement.style.inset = "0";
			renderer.domElement.style.width = "100%";
			renderer.domElement.style.height = "100%";
			renderer.domElement.style.pointerEvents = "none";
			renderer.domElement.setAttribute("aria-hidden", "true");
			container.appendChild(renderer.domElement);

			const root = new THREE.Group();
			scene.add(root);

			const disposables: Array<{ dispose(): void }> = [];

			// Architectural base drafting grid
			const grid = new THREE.GridHelper(5.8, 14, 0x0b43c6, 0xd8e2f0);
			grid.position.y = -0.7;
			root.add(grid);
			disposables.push(grid.geometry);
			if (Array.isArray(grid.material)) grid.material.forEach((m) => disposables.push(m));
			else disposables.push(grid.material);

			const platterSpecs = [
				{ y: -0.25, w: 3.3, d: 2.1, color: 0x0b1220, opacity: 0.55 },
				{ y: 0.4, w: 2.9, d: 1.85, color: 0x0b43c6, opacity: 0.72 },
				{ y: 1.05, w: 2.45, d: 1.5, color: 0x0047ff, opacity: 0.92 },
			];

			const platters: Array<{ mesh: import("three").LineSegments; baseY: number }> = [];
			for (const spec of platterSpecs) {
				const boxGeo = new THREE.BoxGeometry(spec.w, 0.08, spec.d);
				const geo = new THREE.EdgesGeometry(boxGeo);
				boxGeo.dispose();
				const mat = new THREE.LineBasicMaterial({ color: spec.color, transparent: true, opacity: spec.opacity });
				disposables.push(geo, mat);
				const wire = new THREE.LineSegments(geo, mat);
				wire.position.y = spec.y;
				root.add(wire);
				platters.push({ mesh: wire, baseY: spec.y });
			}

			const traceOffsets: Array<[number, number]> = [
				[-1.0, -0.45],
				[-0.5, 0.45],
				[0, 0],
				[0.5, -0.45],
				[1.0, 0.45],
			];
			const pulses: Array<{ dot: import("three").Mesh; phase: number; x: number; z: number }> = [];
			const dotGeo = new THREE.SphereGeometry(0.055, 10, 10);
			const dotMat = new THREE.MeshBasicMaterial({ color: 0x0047ff });
			disposables.push(dotGeo, dotMat);

			traceOffsets.forEach(([x, z], idx) => {
				const lineGeo = new THREE.BufferGeometry().setFromPoints([
					new THREE.Vector3(x, -0.7, z),
					new THREE.Vector3(x, 1.4, z),
				]);
				const lineMat = new THREE.LineBasicMaterial({ color: 0x0b43c6, transparent: true, opacity: 0.35 });
				disposables.push(lineGeo, lineMat);
				root.add(new THREE.Line(lineGeo, lineMat));

				const dot = new THREE.Mesh(dotGeo, dotMat);
				dot.position.set(x, 0, z);
				root.add(dot);
				pulses.push({ dot, phase: idx * 1.15, x, z });
			});

			let pointerX = 0;
			let pointerY = 0;
			const onPointer = (event: PointerEvent) => {
				const rect = container.getBoundingClientRect();
				if (rect.width === 0 || rect.height === 0) return;
				pointerX = ((event.clientX - rect.left) / rect.width - 0.5) * 0.35;
				pointerY = ((event.clientY - rect.top) / rect.height - 0.5) * 0.22;
			};
			window.addEventListener("pointermove", onPointer, { passive: true });

			let visible = true;
			const observer = new IntersectionObserver(
				(entries) => {
					visible = entries[0]?.isIntersecting ?? true;
				},
				{ threshold: 0.05 },
			);
			observer.observe(container);

			const onResize = () => {
				const w = Math.max(container.clientWidth, 280);
				const h = Math.max(container.clientHeight, 220);
				camera.aspect = w / h;
				camera.updateProjectionMatrix();
				renderer.setSize(w, h);
			};
			window.addEventListener("resize", onResize);

			setWebglActive(true);
			let raf = 0;
			const started = performance.now();

			const tick = (now: number) => {
				raf = requestAnimationFrame(tick);
				if (!visible || document.hidden) return;
				const t = (now - started) * 0.001;
				root.rotation.y += (0.28 + pointerX + Math.sin(t * 0.35) * 0.1 - root.rotation.y) * 0.05;
				root.rotation.x += (pointerY * 0.5 - root.rotation.x) * 0.05;

				for (let i = 0; i < platters.length; i++) {
					const item = platters[i]!;
					item.mesh.position.y = item.baseY + Math.sin(t * 1.1 + i * 0.9) * 0.04;
				}
				for (const pulse of pulses) {
					const progress = (t * 0.55 + pulse.phase) % 1;
					pulse.dot.position.set(pulse.x, -0.65 + progress * 2.0, pulse.z);
				}
				renderer.render(scene, camera);
			};
			raf = requestAnimationFrame(tick);

			cleanup = () => {
				cancelAnimationFrame(raf);
				observer.disconnect();
				window.removeEventListener("pointermove", onPointer);
				window.removeEventListener("resize", onResize);
				disposables.forEach((d) => d.dispose());
				renderer.dispose();
				renderer.domElement.remove();
			};
		};

		const schedule = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
		let idleHandle: number | undefined;
		let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
		if (schedule) {
			idleHandle = schedule(() => {
				void boot();
			}, { timeout: 1200 });
		} else {
			timeoutHandle = setTimeout(() => {
				void boot();
			}, 300);
		}

		return () => {
			disposed = true;
			const cancelIdle = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
			if (idleHandle !== undefined && cancelIdle) cancelIdle(idleHandle);
			if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
			cleanup?.();
		};
	}, []);

	return (
		<div
			ref={hostRef}
			className="draft-frame draft-crosshair vellum-grid relative flex min-h-[300px] min-w-0 w-full flex-col justify-between overflow-hidden p-4 sm:min-h-[380px] sm:p-5"
			aria-label="Isometric schematic of Sektor's 5-tool MCP and D1 branching layers"
		>
			<div className="relative z-10 flex items-center justify-between gap-2 font-mono text-[11px] text-muted">
				<span className="truncate">SCHEMATIC // 5-TOOL EDGE</span>
				<span className="shrink-0 whitespace-nowrap rounded-xs border border-border bg-surface px-1.5 py-0.5 text-accent">
					{webglActive ? "WEBGL WIREFRAME" : "SVG BLUEPRINT"}
				</span>
			</div>

			{/* Isolated canvas stage so WebGL wireframe never overlaps header or KPI strip */}
			<div ref={stageRef} className="relative my-2 flex min-h-[220px] flex-1 items-center justify-center overflow-hidden sm:min-h-[250px]">
				<svg
					viewBox="0 0 460 270"
					className={`relative z-0 mx-auto w-full max-w-[440px] transition-opacity duration-300 ${webglActive ? "opacity-0" : "opacity-100"}`}
					role="img"
					aria-label="Sektor three-layer isometric blueprint: L0 Brief, Policy Gate, and D1 CoW Branching"
				>
					<defs>
						<pattern id="bp-grid" width="20" height="20" patternUnits="userSpaceOnUse">
							<path d="M 20 0 L 0 0 0 20" fill="none" stroke="#D8E2F0" strokeWidth="0.7" />
						</pattern>
					</defs>
					<rect x="8" y="8" width="444" height="254" fill="url(#bp-grid)" stroke="#D8E2F0" strokeWidth="1" />
					<polygon points="230,152 382,198 230,244 78,198" fill="#FFFFFF" fillOpacity="0.92" stroke="#0B1220" strokeWidth="1.4" />
					<text x="95" y="202" fontFamily="ui-monospace,monospace" fontSize="9.5" fill="#475569">L2 · D1 CoW + KV</text>
					<polygon points="230,96 364,136 230,176 96,136" fill="#EFF6FF" fillOpacity="0.88" stroke="#0B43C6" strokeWidth="1.5" />
					<text x="115" y="140" fontFamily="ui-monospace,monospace" fontSize="9.5" fill="#0B43C6">L1 · APCA + POLICY</text>
					<polygon points="230,38 344,72 230,106 116,72" fill="#FFFFFF" fillOpacity="0.96" stroke="#0047FF" strokeWidth="1.8" />
					<text x="158" y="75" fontFamily="ui-monospace,monospace" fontSize="10" fontWeight="700" fill="#0B1220">L0 · {toolCount}-TOOL MCP ({briefTokens} tok)</text>
					{[160, 195, 230, 265, 300].map((x, idx) => (
						<g key={x}>
							<line x1={x} y1={72 + Math.abs(idx - 2) * 8} x2={x} y2={198 + Math.abs(idx - 2) * 6} stroke="#0047FF" strokeWidth="1" strokeDasharray="3 3" opacity="0.65" />
							<circle cx={x} cy={136 + (idx % 2 === 0 ? -6 : 6)} r="3" fill="#0B43C6" />
						</g>
					))}
					<line x1="392" y1="72" x2="416" y2="72" stroke="#475569" strokeWidth="1" />
					<line x1="392" y1="198" x2="416" y2="198" stroke="#475569" strokeWidth="1" />
					<line x1="412" y1="72" x2="412" y2="198" stroke="#475569" strokeWidth="1" />
					<text x="418" y="139" fontFamily="ui-monospace,monospace" fontSize="9" fill="#0B1220">{beaconBytes}B</text>
				</svg>
			</div>

			<div className="relative z-10 grid grid-cols-3 gap-2 border-t border-border bg-surface/95 pt-3 font-mono text-[11px]">
				<div>
					<span className="block text-muted">L0 BRIEF</span>
					<strong className="tabular-nums text-fg">{briefTokens} tok</strong>
				</div>
				<div>
					<span className="block text-muted">MCP CEILING</span>
					<strong className="tabular-nums text-accent">{toolCount} tools exact</strong>
				</div>
				<div>
					<span className="block text-muted">BEACON</span>
					<strong className="tabular-nums text-fg">{beaconBytes} B gz</strong>
				</div>
			</div>
		</div>
	);
}
