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
