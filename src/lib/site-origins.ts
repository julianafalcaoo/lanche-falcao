const localOrigin = "http://127.0.0.1:3106";

export function areaOrigins() {
  const client = process.env.LF_CLIENT_ORIGIN?.trim();
  const admin = process.env.LF_ADMIN_ORIGIN?.trim();
  if (!client && !admin) return null;
  const validOrigin = (value: string | undefined): value is string =>
    !!value && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/.test(value);
  if (!validOrigin(client) || !validOrigin(admin) || client === admin) return { client: null, admin: null };
  return { client, admin };
}

export function matchesRequestOrigin(headers: Headers, origin: string) {
  const { host, protocol, port } = new URL(origin);
  return headers.get("host")?.toLowerCase() === host &&
    !headers.has("forwarded") &&
    [null, host].includes(headers.get("x-forwarded-host")?.toLowerCase() ?? null) &&
    [null, protocol.slice(0, -1)].includes(headers.get("x-forwarded-proto")) &&
    [null, port || "443"].includes(headers.get("x-forwarded-port"));
}

export function mutationOrigin(request: Request, area: "client" | "admin") {
  const origins = areaOrigins();
  if (origins) {
    const origin = origins[area];
    return origin && matchesRequestOrigin(request.headers, origin) ? origin : null;
  }

  const url = new URL(request.url);
  if (process.env.NODE_ENV === "development" && process.env.VERCEL !== "1" &&
      process.env.HOMOLOGACAO_CHECKOUT_ORIGIN === localOrigin && url.port === "3106") {
    return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
      matchesRequestOrigin(request.headers, localOrigin) ? localOrigin : null;
  }
  return url.origin;
}

export function isAdminPath(path: string) {
  return path === "/admin" || path.startsWith("/admin/") ||
    path === "/api/admin" || path.startsWith("/api/admin/");
}

export function isSharedAsset(path: string) {
  return path.startsWith("/_next/static/") || path === "/icon.png";
}
