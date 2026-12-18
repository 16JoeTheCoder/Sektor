/** Admin-side client for Sektor's private plugin routes (CSRF header via EmDash apiFetch). */
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";

export async function callSektor<T>(route: string, body: unknown = {}): Promise<T> {
	const response = await apiFetch(`/_emdash/api/plugins/sektor/${route}`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-sektor-origin": "admin" },
		body: JSON.stringify(body),
	});
	return parseApiResponse<T>(response, `Sektor ${route} request failed`);
}

export async function getSektor<T>(route: string): Promise<T> {
	const response = await apiFetch(`/_emdash/api/plugins/sektor/${route}`, {
		method: "GET",
		headers: { "x-sektor-origin": "admin" },
	});
	return parseApiResponse<T>(response, `Sektor ${route} request failed`);
}
