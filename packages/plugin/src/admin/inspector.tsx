/**
 * Zod-auto-generated property inspector. Renders from the section schema's JSON Schema
 * (zod 4 `z.toJSONSchema`) so it handles strings, numbers, booleans, enums, arrays,
 * nested objects and image objects ({ src, alt }), plus canonical-fact binding.
 */
import { escapePointerSegment, type TokenMap } from "@sektor/core";
import { useId, type ReactNode } from "react";

export interface JsonSchemaNode {
	type?: string | string[];
	properties?: Record<string, JsonSchemaNode>;
	items?: JsonSchemaNode;
	enum?: unknown[];
	required?: string[];
	maxLength?: number;
	minimum?: number;
	maximum?: number;
	default?: unknown;
	description?: string;
	anyOf?: JsonSchemaNode[];
}

interface FieldProps {
	name: string;
	pointer: string;
	schema: JsonSchemaNode;
	value: unknown;
	onChange(value: unknown): void;
	factKeys: readonly string[];
	bindings: Record<string, string>;
	onBind(pointer: string, factRef: string | null): void;
}

const LONG_TEXT = /description|body|text|copy|subheadline|summary|answer|quote/i;

function primaryType(schema: JsonSchemaNode): string {
	if (schema.enum) return "enum";
	const nonNull = schema.anyOf?.find((option) => option.type !== "null");
	if (nonNull) return primaryType(nonNull);
	if (Array.isArray(schema.type)) return schema.type.find((type) => type !== "null") ?? "string";
	return schema.type ?? "string";
}

function unwrap(schema: JsonSchemaNode): JsonSchemaNode {
	return schema.anyOf?.find((option) => option.type !== "null") ?? schema;
}

function isImageSchema(schema: JsonSchemaNode): boolean {
	return Boolean(schema.properties?.src && schema.properties.alt);
}

function emptyFor(schema: JsonSchemaNode): unknown {
	const node = unwrap(schema);
	if (node.default !== undefined) return structuredClone(node.default);
	switch (primaryType(node)) {
		case "number":
		case "integer":
			return node.minimum ?? 0;
		case "boolean":
			return false;
		case "array":
			return [];
		case "object": {
			const out: Record<string, unknown> = {};
			for (const key of node.required ?? []) {
				const child = node.properties?.[key];
				if (child) out[key] = emptyFor(child);
			}
			return out;
		}
		case "enum":
			return node.enum?.[0] ?? "";
		default:
			return "";
	}
}

function FactBinder({ pointer, factKeys, bindings, onBind }: Pick<FieldProps, "pointer" | "factKeys" | "bindings" | "onBind">) {
	if (factKeys.length === 0) return null;
	const bound = bindings[pointer];
	return (
		<select
			className="sektor-bind"
			aria-label="Bind to canonical fact"
			value={bound ?? ""}
			onChange={(event) => onBind(pointer, event.target.value === "" ? null : event.target.value)}
		>
			<option value="">⛓ static</option>
			{factKeys.map((key) => (
				<option key={key} value={`facts.${key}`}>
					facts.{key}
				</option>
			))}
		</select>
	);
}

function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
	return (
		<div className="sektor-row">
			<label htmlFor={htmlFor}>{label}</label>
			<div className="sektor-row-control">{children}</div>
		</div>
	);
}

export function SchemaField(props: FieldProps): ReactNode {
	const id = useId();
	const schema = unwrap(props.schema);
	const type = primaryType(schema);
	const bound = props.bindings[props.pointer];

	if (type === "object" && isImageSchema(schema)) {
		const image = (props.value ?? {}) as Record<string, unknown>;
		return (
			<fieldset className="sektor-fieldset">
				<legend>{props.name} (image)</legend>
				<Row label="src" htmlFor={`${id}-src`}>
					<input id={`${id}-src`} value={String(image.src ?? "")} onChange={(e) => props.onChange({ ...image, src: e.target.value })} />
				</Row>
				<Row label="alt" htmlFor={`${id}-alt`}>
					<input
						id={`${id}-alt`}
						value={String(image.alt ?? "")}
						aria-invalid={String(image.alt ?? "").trim() === ""}
						onChange={(e) => props.onChange({ ...image, alt: e.target.value })}
					/>
				</Row>
			</fieldset>
		);
	}
	if (type === "object") {
		const record = (props.value ?? {}) as Record<string, unknown>;
		return (
			<fieldset className="sektor-fieldset">
				<legend>{props.name}</legend>
				{Object.entries(schema.properties ?? {}).map(([key, child]) => (
					<SchemaField
						{...props}
						key={key}
						name={key}
						pointer={`${props.pointer}/${escapePointerSegment(key)}`}
						schema={child}
						value={record[key]}
						onChange={(next) => {
							const updated = { ...record };
							if (next === undefined) delete updated[key];
							else updated[key] = next;
							props.onChange(updated);
						}}
					/>
				))}
			</fieldset>
		);
	}
	if (type === "array") {
		const list = Array.isArray(props.value) ? props.value : [];
		const itemSchema = schema.items ?? { type: "string" };
		const move = (from: number, to: number) => {
			if (to < 0 || to >= list.length) return;
			const next = [...list];
			const [item] = next.splice(from, 1);
			next.splice(to, 0, item);
			props.onChange(next);
		};
		return (
			<fieldset className="sektor-fieldset">
				<legend>
					{props.name} ({list.length})
				</legend>
				{list.map((item, index) => (
					<div className="sektor-array-item" key={index}>
						<SchemaField
							{...props}
							name={`${props.name}[${index}]`}
							pointer={`${props.pointer}/${index}`}
							schema={itemSchema}
							value={item}
							onChange={(next) => props.onChange(list.map((entry, i) => (i === index ? next : entry)))}
						/>
						<div className="sektor-array-actions">
							<button type="button" onClick={() => move(index, index - 1)} aria-label="Move up">
								↑
							</button>
							<button type="button" onClick={() => move(index, index + 1)} aria-label="Move down">
								↓
							</button>
							<button type="button" onClick={() => props.onChange(list.filter((_, i) => i !== index))} aria-label="Remove item">
								✕
							</button>
						</div>
					</div>
				))}
				<button type="button" className="sektor-add" onClick={() => props.onChange([...list, emptyFor(itemSchema)])}>
					+ Add {props.name} item
				</button>
			</fieldset>
		);
	}
	if (type === "boolean") {
		return (
			<Row label={props.name} htmlFor={id}>
				<input id={id} type="checkbox" checked={props.value === true} onChange={(e) => props.onChange(e.target.checked)} />
			</Row>
		);
	}
	if (type === "enum") {
		return (
			<Row label={props.name} htmlFor={id}>
				<select id={id} value={String(props.value ?? "")} onChange={(e) => props.onChange(e.target.value)}>
					{(schema.enum ?? []).map((option) => (
						<option key={String(option)} value={String(option)}>
							{String(option)}
						</option>
					))}
				</select>
			</Row>
		);
	}
	if (type === "number" || type === "integer") {
		return (
			<Row label={props.name} htmlFor={id}>
				<input
					id={id}
					type="number"
					disabled={Boolean(bound)}
					value={typeof props.value === "number" ? props.value : ""}
					{...(schema.minimum !== undefined ? { min: schema.minimum } : {})}
					{...(schema.maximum !== undefined ? { max: schema.maximum } : {})}
					onChange={(e) => props.onChange(e.target.value === "" ? undefined : Number(e.target.value))}
				/>
				<FactBinder {...props} />
			</Row>
		);
	}
	const text = typeof props.value === "string" ? props.value : props.value === undefined ? "" : String(props.value);
	const long = LONG_TEXT.test(props.name) || (schema.maxLength ?? 0) > 140;
	return (
		<Row label={props.name} htmlFor={id}>
			{long ? (
				<textarea id={id} rows={3} disabled={Boolean(bound)} value={text} onChange={(e) => props.onChange(e.target.value)} />
			) : (
				<input id={id} disabled={Boolean(bound)} value={text} onChange={(e) => props.onChange(e.target.value)} />
			)}
			<FactBinder {...props} />
		</Row>
	);
}

/** `@theme` token inspector restricted to the section's whitelist. */
export function TokenInspector({
	allowedTokens,
	themeTokens,
	value,
	onChange,
}: {
	allowedTokens: readonly string[];
	themeTokens: TokenMap;
	value: Record<string, string>;
	onChange(next: Record<string, string>): void;
}): ReactNode {
	const id = useId();
	const references = Object.keys(themeTokens)
		.filter((name) => name.startsWith("--token-") || name.startsWith("--color-"))
		.sort();
	if (allowedTokens.length === 0) return <p className="sektor-muted">This section exposes no token overrides.</p>;
	return (
		<div>
			{allowedTokens.map((token, index) => (
				<Row key={token} label={token} htmlFor={`${id}-${index}`}>
					<select
						id={`${id}-${index}`}
						value={value[token] ?? ""}
						onChange={(event) => {
							const next = { ...value };
							if (event.target.value === "") delete next[token];
							else next[token] = event.target.value;
							onChange(next);
						}}
					>
						<option value="">(theme default)</option>
						{references.map((ref) => (
							<option key={ref} value={`var(${ref})`}>
								{ref} · {themeTokens[ref]}
							</option>
						))}
					</select>
				</Row>
			))}
		</div>
	);
}
