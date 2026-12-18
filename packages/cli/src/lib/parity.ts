/**
 * Static schema-vs-mirror drift check: proves `Preview.tsx`'s props are assignable
 * from `z.infer<typeof schema>` (and are not `any`) using the TypeScript compiler API
 * with the site's own tsconfig.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import ts from "typescript";

export interface ParityResult {
	sectionType: string;
	ok: boolean;
	diagnostics: string[];
}

function toImport(from: string, to: string): string {
	const rel = relative(from, to).split(sep).join("/").replace(/\.(tsx?|ts)$/, "");
	return rel.startsWith(".") ? rel : `./${rel}`;
}

export function checkPreviewParity(root: string, sectionTypes: readonly string[]): ParityResult[] {
	if (sectionTypes.length === 0) return [];
	const workDir = resolve(root, "node_modules", ".sektor-parity");
	rmSync(workDir, { recursive: true, force: true });
	mkdirSync(workDir, { recursive: true });
	const checkFiles = new Map<string, string>();
	for (const type of sectionTypes) {
		const dir = resolve(root, "src", "sections", type);
		const file = join(workDir, `${type}.check.ts`);
		writeFileSync(
			file,
			[
				`import type { z } from "zod";`,
				`import type { schema } from "${toImport(workDir, join(dir, "schema.ts"))}";`,
				`import Preview from "${toImport(workDir, join(dir, "Preview.tsx"))}";`,
				`type Expected = z.infer<typeof schema>;`,
				`type Accepted = Parameters<typeof Preview>[0];`,
				`type IsAny<T> = 0 extends 1 & T ? true : false;`,
				`export const propsAreTyped: IsAny<Accepted> = false;`,
				`export const previewAcceptsSchema: (props: Expected) => unknown = Preview;`,
				"",
			].join("\n"),
		);
		checkFiles.set(file, type);
	}

	const configPath = ts.findConfigFile(root, (path) => ts.sys.fileExists(path), "tsconfig.json");
	let options: ts.CompilerOptions = { strict: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
	if (configPath) {
		const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
				throw new Error(`tsconfig error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
			},
		});
		if (parsed) options = parsed.options;
	}
	const program = ts.createProgram([...checkFiles.keys()], { ...options, noEmit: true, skipLibCheck: true, types: [] });
	const results = new Map<string, string[]>(sectionTypes.map((type) => [type, []]));
	for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
		const fileName = diagnostic.file?.fileName ? resolve(diagnostic.file.fileName) : undefined;
		let type: string | undefined = fileName ? checkFiles.get(fileName) : undefined;
		if (!type && fileName) {
			type = sectionTypes.find((candidate) => fileName.startsWith(resolve(root, "src", "sections", candidate) + sep));
		}
		if (!type) continue;
		const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
		const where = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
		const location = fileName ? `${relative(root, fileName)}${where ? `:${where.line + 1}` : ""}` : "";
		results.get(type)?.push(`${location} ${message}`.trim());
	}
	rmSync(workDir, { recursive: true, force: true });
	return sectionTypes.map((type) => {
		const diagnostics = results.get(type) ?? [];
		return { sectionType: type, ok: diagnostics.length === 0, diagnostics };
	});
}
