/**
 * MCP wire accounting with the real `o200k_base` tokenizer (js-tiktoken).
 * Every tool call is a JSON-RPC 2.0 `tools/call` request + response. Per model turn the
 * client re-injects the `tools/list` definitions, so:
 *   input  = toolSchemaTokensPerTurn + tokens(response envelope)
 *   output = tokens(request envelope)
 */
import { getEncoding } from "js-tiktoken";

const encoder = getEncoding("o200k_base");

export const TOKENIZER = "o200k_base";

export function countTokens(text: string): number {
	return encoder.encode(text).length;
}

export interface WireTool {
	name: string;
	description: string;
	inputSchema: unknown;
}

export interface CallRecord {
	tool: string;
	requestTokens: number;
	responseTokens: number;
	inputTokens: number;
	outputTokens: number;
	ok: boolean;
}

export class WireSession {
	private id = 0;
	readonly calls: CallRecord[] = [];
	/** Raw payloads (only kept when SEKTOR_BENCH_DUMP is set, for reproducibility checks). */
	readonly wire: string[] = [];
	readonly schemaTokensPerTurn: number;

	constructor(readonly tools: readonly WireTool[]) {
		this.schemaTokensPerTurn = countTokens(JSON.stringify({ tools }));
	}

	/** Account one tool call; `invoke` runs the real handler and returns its JSON result. */
	async call(name: string, args: Record<string, unknown>, invoke: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
		this.id++;
		const request = JSON.stringify({ jsonrpc: "2.0", id: this.id, method: "tools/call", params: { name, arguments: args } });
		const result = await invoke();
		const isError = result.ok === false;
		const response = JSON.stringify({ jsonrpc: "2.0", id: this.id, result: { content: [{ type: "text", text: JSON.stringify(result) }], ...(isError ? { isError: true } : {}) } });
		const requestTokens = countTokens(request);
		const responseTokens = countTokens(response);
		this.calls.push({ tool: name, requestTokens, responseTokens, inputTokens: this.schemaTokensPerTurn + responseTokens, outputTokens: requestTokens, ok: !isError });
		if (process.env.SEKTOR_BENCH_DUMP) this.wire.push(request, response);
		return result;
	}

	mark(): number {
		return this.calls.length;
	}

	slice(from: number, to = this.calls.length): { calls: CallRecord[]; roundTrips: number; inputTokens: number; outputTokens: number } {
		const calls = this.calls.slice(from, to);
		return {
			calls,
			roundTrips: calls.length,
			inputTokens: calls.reduce((sum, call) => sum + call.inputTokens, 0),
			outputTokens: calls.reduce((sum, call) => sum + call.outputTokens, 0),
		};
	}
}
