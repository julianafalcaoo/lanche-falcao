import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const runtime = "nodejs";

const initializer = `"use strict";
SwaggerUIBundle({
  url: "/api/openapi",
  dom_id: "#swagger-ui",
  supportedSubmitMethods: [],
  tryItOutEnabled: false,
  queryConfigEnabled: false,
  persistAuthorization: false,
  validatorUrl: null,
  requestInterceptor(request) {
    const url = new URL(request.url, window.location.origin);
    if (url.href !== window.location.origin + "/api/openapi" || (request.method || "GET").toUpperCase() !== "GET") {
      throw new Error("A documentação só carrega a especificação local.");
    }
    request.credentials = "omit";
    return request;
  }
});`;

const assets = new Map([
  ["swagger-ui-bundle.js", "text/javascript; charset=utf-8"],
  ["swagger-ui.css", "text/css; charset=utf-8"],
]);

export async function GET(_request: Request, context: { params: Promise<{ asset: string }> }) {
  const { asset } = await context.params;
  if (asset === "init.js") return new Response(initializer, {
    headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" },
  });
  const contentType = assets.get(asset);
  if (!contentType) return new Response(null, { status: 404 });
  const bytes = await readFile(join(process.cwd(), "node_modules", "swagger-ui-dist", asset));
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
