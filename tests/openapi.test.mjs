import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import SwaggerParser from "@apidevtools/swagger-parser";
import { parse } from "yaml";
import { GET as openApi } from "../src/app/api/openapi/route.ts";

const verbs = ["get", "post", "patch", "delete", "put", "options", "head", "trace"];
const adminMethods = {
  sessao: ["get", "post", "delete"],
  painel: ["get"],
  clientes: ["get"],
  pedidos: ["get"],
  pedido: ["get", "post"],
};

function operations(document) {
  return Object.entries(document.paths).flatMap(([path, item]) => verbs
    .filter(method => item[method]).map(method => `${method} ${path}`)).sort();
}

async function routeOperations() {
  const root = "src/app/api";
  const files = await readdir(root, { recursive: true });
  const entries = await Promise.all(files.filter(file => /(?:^|[/\\])route\.ts$/.test(file)).map(async file => {
    const source = await readFile(`${root}/${file}`, "utf8");
    const path = "/api/" + file.replaceAll("\\", "/").replace(/\/route\.ts$/, "").replace(/\[([^\]]+)\]/g, "{$1}");
    const declared = [...source.matchAll(/^export (?:async )?function (\w+)\(/gm)]
      .map(match => match[1].toLowerCase()).filter(method => verbs.includes(method));
    if (path !== "/api/admin/{resource}") return declared.map(method => `${method} ${path}`);
    const actualResources = [...source.matchAll(/resource(?:\s*\)|)\s*(?:===|!==)\s*"([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual([...new Set(actualResources)].sort(), Object.keys(adminMethods).sort());
    const admin = Object.entries(adminMethods).flatMap(([resource, methods]) =>
      methods.map(method => {
        assert.ok(declared.includes(method));
        return `${method} /api/admin/${resource}`;
      }));
    return admin;
  }));
  return entries.flat().sort();
}

function visitRefs(value) {
  if (!value || typeof value !== "object") return;
  if ("$ref" in value) assert.match(value.$ref, /^#\/components\//);
  Object.values(value).forEach(visitRefs);
}

test("OpenAPI 3.1 válido cobre todos os métodos explícitos das rotas reais", async () => {
  const doc = parse(await readFile("docs/openapi.yaml", "utf8"));
  visitRefs(doc);
  assert.deepEqual(operations(doc), await routeOperations());
  await SwaggerParser.validate(doc, { resolve: { external: false } });
});

test("somente a homologação em loopback recebe as rotas administrativas e internas", async t => {
  const names = ["NODE_ENV", "VERCEL", "VERCEL_ENV", "HOMOLOGACAO_CHECKOUT_ORIGIN"];
  const original = names.map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const local = "http://127.0.0.1:3106";
  Object.assign(process.env, { NODE_ENV: "development", VERCEL: "", VERCEL_ENV: "", HOMOLOGACAO_CHECKOUT_ORIGIN: local });
  const get = async (url = local, headers = { host: "127.0.0.1:3106" }) => {
    const result = await openApi(new Request(url + "/api/openapi", { headers }));
    assert.equal(result.status, 200);
    assert.match(result.headers.get("cache-control"), /no-store/);
    return result.json();
  };
  const full = await get();
  assert.ok(full.paths["/api/admin/pedido"]);
  assert.ok(full.paths["/api/webhooks/mercado-pago"]);
  assert.ok(full.paths["/api/interno/pagamentos/reconciliar"]);

  function assertPublic(doc) {
    assert.ok(doc.paths["/api/pedidos"]);
    assert.ok(doc.components.securitySchemes.cliente);
    assert.deepEqual(operations(doc), operations(full).filter(entry => !/ \/api\/(admin|interno|webhooks)\//.test(entry)));
    assert.doesNotMatch(JSON.stringify(doc), /__Host-lf_admin|Assinatura enviada pelo provedor|PedidoDetalheAdmin|x-local-only/);
  }

  assertPublic(await get(local, { host: "externo.invalid" }));
  assertPublic(await get(local, { host: "127.0.0.1:3106", "x-forwarded-host": "externo.invalid" }));
  assertPublic(await get(local, { host: "127.0.0.1:3106", forwarded: "host=externo.invalid" }));
  assertPublic(await get("https://loja.example.test"));
  process.env.VERCEL = "1";
  assertPublic(await get());
  process.env.VERCEL = "";
  process.env.NODE_ENV = "production";
  const publicDoc = await get();
  assertPublic(publicDoc);
  await SwaggerParser.validate(publicDoc, { resolve: { external: false } });
});
