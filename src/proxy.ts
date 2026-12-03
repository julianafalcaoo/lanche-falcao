import { NextResponse, type NextRequest } from "next/server";
import { areaOrigins, isAdminPath, isSharedAsset, matchesRequestOrigin } from "./lib/site-origins";

function unavailable(status: number) {
  return new NextResponse(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function proxy(request: NextRequest) {
  const origins = areaOrigins();
  if (!origins) return NextResponse.next();
  if (!origins.client || !origins.admin) return unavailable(503);

  const client = matchesRequestOrigin(request.headers, origins.client);
  const admin = matchesRequestOrigin(request.headers, origins.admin);
  const path = request.nextUrl.pathname;
  if (!client && !admin) {
    // Vercel Cron can use a deployment URL. The route still checks CRON_SECRET.
    if (path === "/api/interno/pagamentos/reconciliar" && request.method === "GET" &&
        process.env.VERCEL_ENV === "production" &&
        [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].some(host =>
          host && matchesRequestOrigin(request.headers, `https://${host}`))) {
      return NextResponse.next();
    }
    return unavailable(421);
  }
  if (admin && path === "/" && ["GET", "HEAD"].includes(request.method)) {
    const response = NextResponse.redirect(new URL("/admin", origins.admin));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  if (isSharedAsset(path) || isAdminPath(path) === admin) return NextResponse.next();
  return unavailable(404);
}
