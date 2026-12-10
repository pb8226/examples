export function rejectCrossSite(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return null;
  if (site) return jsonError(403, "cross-site");
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return jsonError(403, "cross-site");
  return null;
}

export function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "private, no-store" } });
}

export async function readJson(request: Request, maxBytes = 8_000): Promise<unknown | Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return jsonError(413, "too-large");
  const reader = request.body?.getReader();
  if (!reader) return jsonError(400, "bad-json");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return jsonError(413, "too-large");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(new TextDecoder().decode(concatBytes(chunks))) as unknown;
  } catch {
    return jsonError(400, "bad-json");
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
