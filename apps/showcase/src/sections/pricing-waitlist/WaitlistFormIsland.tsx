/**
 * Real D1 waitlist form (`POST /api/waitlist`) with hidden honeypot and smooth state feedback.
 */
import { domAnimation, LazyMotion, m } from "motion/react";
import { useState, type SyntheticEvent } from "react";

export default function WaitlistFormIsland() {
	const [email, setEmail] = useState("");
	const [role, setRole] = useState("agency");
	const [sitesCount, setSitesCount] = useState("5-25");
	const [honeypot, setHoneypot] = useState("");
	const [status, setStatus] = useState<"idle" | "submitting" | "created" | "already_registered" | "error">("idle");
	const [message, setMessage] = useState<string | null>(null);

	const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
		event.preventDefault();
		setStatus("submitting");
		setMessage(null);
		try {
			const res = await fetch("/api/waitlist", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					email,
					role,
					sitesCount,
					company_website: honeypot,
				}),
			});
			const data = (await res.json()) as { status?: string; message?: string };
			if (res.status === 201 && data.status === "created") {
				setStatus("created");
				setMessage("Registered in Cloudflare D1. We will reach out as Sektor Cloud agency cohorts open.");
				setEmail("");
			} else if (res.status === 200 && data.status === "already_registered") {
				setStatus("already_registered");
				setMessage("This email is already on the Sektor Cloud waitlist — your spot is reserved.");
			} else {
				setStatus("error");
				setMessage(data.message ?? "Could not save waitlist entry.");
			}
		} catch (err) {
			setStatus("error");
			setMessage(err instanceof Error ? err.message : "Network error submitting waitlist.");
		}
	};

	return (
		<LazyMotion features={domAnimation}>
			<form onSubmit={onSubmit} className="mt-4 space-y-3" noValidate>
				{/* Hidden honeypot field (never shown to human visitors) */}
				<div hidden aria-hidden="true">
					<label htmlFor="company_website">Company Website</label>
					<input
						id="company_website"
						name="company_website"
						type="text"
						tabIndex={-1}
						autoComplete="off"
						value={honeypot}
						onChange={(e) => setHoneypot(e.target.value)}
					/>
				</div>

				<div>
					<label htmlFor="waitlist-email" className="block font-mono text-[11px] uppercase text-muted">
						Work Email
					</label>
					<input
						id="waitlist-email"
						type="email"
						required
						placeholder="architect@studio.dev"
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						className="mt-1 min-h-11 w-full rounded-xs border border-border bg-bg px-3 text-sm text-fg placeholder:text-muted/70 focus:border-blueprint"
					/>
				</div>

				<div className="grid grid-cols-2 gap-2.5">
					<div>
						<label htmlFor="waitlist-role" className="block font-mono text-[11px] uppercase text-muted">
							Team Profile
						</label>
						<select
							id="waitlist-role"
							value={role}
							onChange={(e) => setRole(e.target.value)}
							className="mt-1 min-h-11 w-full rounded-xs border border-border bg-bg px-2.5 text-sm text-fg"
						>
							<option value="agency">Digital Agency</option>
							<option value="saas">SaaS Engineering</option>
							<option value="indie">Solo Builder</option>
						</select>
					</div>
					<div>
						<label htmlFor="waitlist-sites" className="block font-mono text-[11px] uppercase text-muted">
							Active Sites
						</label>
						<select
							id="waitlist-sites"
							value={sitesCount}
							onChange={(e) => setSitesCount(e.target.value)}
							className="mt-1 min-h-11 w-full rounded-xs border border-border bg-bg px-2.5 text-sm text-fg"
						>
							<option value="1-5">1–5 sites</option>
							<option value="5-25">5–25 sites</option>
							<option value="25+">25+ fleet</option>
						</select>
					</div>
				</div>

				<button
					type="submit"
					disabled={status === "submitting"}
					className="draft-btn-primary w-full font-mono text-xs"
				>
					{status === "submitting" ? "Writing to D1…" : "Request Early Access →"}
				</button>

				{message ? (
					<m.p
						initial={{ opacity: 0, y: 4 }}
						animate={{ opacity: 1, y: 0 }}
						role="status"
						className={`rounded-xs border px-3 py-2 font-mono text-xs ${
							status === "error"
								? "border-fg bg-bg text-fg"
								: "border-[#BFDBFE] bg-[#EFF6FF] text-accent"
						}`}
					>
						{message}
					</m.p>
				) : null}
			</form>
		</LazyMotion>
	);
}
