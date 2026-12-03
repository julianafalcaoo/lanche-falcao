import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { matchesRequestOrigin } from "../../lib/site-origins.ts";

interface OpenApiDocument {
  tags: { name: string; description?: string }[];
  paths: Record<string, Record<string, unknown> & { "x-local-only"?: boolean }>;
  components: Record<string, Record<string, unknown>>;
}

const localOrigin = "http://127.0.0.1:3106";

export function mayReadInternalDocumentation(request: Request) {
  if (process.env.NODE_ENV !== "development" || process.env.VERCEL || process.env.VERCEL_ENV ||
      process.env.HOMOLOGACAO_CHECKOUT_ORIGIN !== localOrigin) return false;
  const url = new URL(request.url);
  return url.protocol === "http:" && url.port === "3106" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
    matchesRequestOrigin(request.headers, localOrigin);
}

function publicDocument(document: OpenApiDocument) {
  const paths = Object.fromEntries(Object.entries(document.paths).filter(([, path]) => !path["x-local-only"]));
  const components: OpenApiDocument["components"] = {};
  const usedTags = new Set<string>();

  function includeComponent(group: string, key: string) {
    const entries = document.components[group];
    if (!entries || !Object.hasOwn(entries, key) || Object.hasOwn(components[group] ?? {}, key)) return;
    const value = entries[key];
    (components[group] ??= {})[key] = value;
    visit(value);
  }

  function visit(value: unknown) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    const fields = value as Record<string, unknown>;
    if (typeof fields.$ref === "string") {
      const match = /^#\/components\/([a-zA-Z]+)\/([a-zA-Z0-9._-]+)$/.exec(fields.$ref);
      if (match) includeComponent(match[1], match[2]);
    }
    if (Array.isArray(fields.security)) {
      for (const requirement of fields.security) {
        for (const name of Object.keys(requirement)) includeComponent("securitySchemes", name);
      }
    }
    if (Array.isArray(fields.tags)) {
      for (const tag of fields.tags) if (typeof tag === "string") usedTags.add(tag);
    }
    Object.values(fields).forEach(visit);
  }

  visit(paths);
  return { ...document, paths, components, tags: document.tags.filter(tag => usedTags.has(tag.name)) };
}

export async function readOpenApiDocument(request: Request) {
  const yaml = await readFile(join(process.cwd(), "docs", "openapi.yaml"), "utf8");
  const document = parse(yaml) as OpenApiDocument;
  return mayReadInternalDocumentation(request) ? document : publicDocument(document);
}
