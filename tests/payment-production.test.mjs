import assert from "node:assert/strict";
import { randomUUID, createHmac, createHash } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { paymentMemory } from "./support/payment-memory.mjs";
import { usePaymentFixture } from "./support/payment-config.mjs";

// Não lê .env, não conecta banco, não envia SMS e não permite rede externa.
process.env.DATABASE_URL = "postgresql://127.0.0.1:1/production_unit";
const { prisma } = await import("../src/lib/prisma.ts");
const { paymentConfig, paymentEnvironment, paymentCreationConfig } = await import("../src/server/mercado-pago/config.ts");
const { parsePayment } = await import("../src/server/mercado-pago/validation.ts");
const { sandboxPixInput, sandboxCardEmail } = await import("../src/server/mercado-pago/sandbox.ts");
const { normalizeOrder } = await import("../src/server/mercado-pago/client.ts");
const { processPayment, paymentView } = await import("../src/server/mercado-pago/service.ts");
const { reconcileAttempt } = await import("../src/server/mercado-pago/reconciliation.ts");
const { reconciliationBatch } = await import("../src/server/mercado-pago/worker.ts");
const { receiveOrderWebhook } = await import("../src/server/mercado-pago/webhook.ts");
const { canPrepare } = await import("../src/server/mercado-pago/states.ts");
const { GET: configRoute } = await import("../src/app/api/pagamentos/config/route.ts");
const { sessionCookieName, tokenHash } = await import("../src/server/auth/session.ts");
const { POST: paymentPost } = await import("../src/app/api/pedidos/[id]/pagamento/route.ts");
const { criarPedido } = await import("../src/server/pedidos/service.ts");
const { products } = await import("../src/data/menu.ts");
const privateKey = "APP_USR-unit-private-not-a-real-credential";
const publicKey = "APP_USR-unit-public-not-a-real-credential";
const payer = { email: "comprador@dominio.com.br" };
let memory, pedido, calls, response, setMode;
const orderId = "ORDproduction000000000001";
function remote(status = "processing", status_detail = "in_process", method = "pix") {
  // Contrato de Orders Pix: live_mode não é garantido. Não inventar esse campo.
  return { id: orderId, type: "online", ...(method === "pix" ? {} : { live_mode: true }), currency: "BRL", country_code: "BRA", external_reference: pedido.id,
    total_amount: "8.00", status, status_detail,
    transactions: { payments: [{ amount: "8.00", status, status_detail,
      payment_method: { id: method, type: method === "pix" ? "bank_transfer" : "credit_card" } }] } };
}
beforeEach(t => {
  setMode = usePaymentFixture(t, "production", privateKey, publicKey);
  for (const [key, value] of Object.entries({ MERCADO_PAGO_AMBIENTE: "production", MERCADO_PAGO_ACCESS_TOKEN: privateKey,
    MERCADO_PAGO_PUBLIC_KEY: publicKey, MERCADO_PAGO_WEBHOOK_SECRET: "production-unit-secret" })) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  memory = paymentMemory(t, prisma);
  pedido = { id: randomUUID(), clienteId: randomUUID(), formaPagamento: "PIX", status: "PEDIDO_RECEBIDO", statusPagamento: "PENDENTE", totalCentavos: 800 };
  memory.insert("pedido", pedido);
  calls = []; response = remote();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(url, /^https:\/\/api\.mercadopago\.com\/v1\/orders/);
    calls.push({ url, init }); return Response.json(response);
  });
});
after(() => prisma.$disconnect());

test("ambiente explícito e credenciais inválidas falham sem rede ou vazamento", () => {
  assert.equal(paymentConfig().environment, "production");
  for (const environment of [undefined, "", "prod", "TEST"]) {
    if (environment === undefined) delete process.env.MERCADO_PAGO_AMBIENTE;
    else process.env.MERCADO_PAGO_AMBIENTE = environment;
    assert.throws(paymentEnvironment, { code: "PAGAMENTO_CONFIGURACAO" });
  }
  process.env.MERCADO_PAGO_AMBIENTE = "production";
  for (const key of ["MERCADO_PAGO_PUBLIC_KEY", "MERCADO_PAGO_ACCESS_TOKEN"]) {
    const original = process.env[key];
    for (const invalid of ["", "TEST-test-key", "APP_USR-with space", publicKey]) {
      process.env[key] = invalid;
      if (key === "MERCADO_PAGO_PUBLIC_KEY" && invalid === publicKey) continue;
      assert.throws(paymentConfig, error => error.code === "PAGAMENTO_CONFIGURACAO" && !error.message.includes(privateKey));
    }
    process.env[key] = original;
  }
  assert.equal(calls.length, 0);
});

test("cobrança produtiva requer deploy, par aprovado e autorização expressa", () => {
  process.env.VERCEL = "";
  assert.throws(paymentConfig, { code: "PAGAMENTO_CONFIGURACAO" });
  setMode("production");
  process.env.MERCADO_PAGO_CREDENTIAL_PAIR_SHA256 = "0".repeat(64);
  assert.throws(paymentConfig, { code: "PAGAMENTO_CONFIGURACAO" });
  setMode("production");
  process.env.MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED = "false";
  assert.equal(paymentConfig().environment, "production");
  assert.throws(paymentCreationConfig, { code: "PAGAMENTO_CONFIGURACAO" });
  assert.equal(calls.length, 0);
});

test("demonstração aceita apenas Preview de teste com par aprovado e banco vinculado", async t => {
  const extras = ["MERCADO_PAGO_ACADEMIC_DEMO", "MERCADO_PAGO_DEMO_DATABASE_SHA256", "DATABASE_URL", "DIRECT_URL"];
  const saved = extras.map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  setMode("test");
  Object.assign(process.env, {
    MERCADO_PAGO_ACADEMIC_DEMO: "true",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED: "false",
    DATABASE_URL: "postgresql://fixture@academico-pooler.example.test/falcao?sslmode=require",
    DIRECT_URL: "postgresql://fixture@academico.example.test/falcao?sslmode=require",
    MERCADO_PAGO_DEMO_DATABASE_SHA256: createHash("sha256").update(JSON.stringify(["academico.example.test", "5432", "/falcao"])).digest("hex"),
  });
  assert.equal(paymentCreationConfig().environment, "test");
  const approved = { ...remote("processed", "accredited"), live_mode: false };
  assert.equal(normalizeOrder(approved, pedido).localStatus, "APROVADO");
  assert.throws(() => normalizeOrder({ ...approved, live_mode: true }, pedido), { code: "RESPOSTA_INVALIDA" });
  for (const [name, value] of Object.entries({
    VERCEL_ENV: "production",
    VERCEL: "",
    MERCADO_PAGO_AMBIENTE: "production",
    MERCADO_PAGO_CREDENTIAL_PAIR_SHA256: "0".repeat(64),
    MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED: "true",
    DATABASE_URL: "postgresql://fixture@outro.example.test/falcao?sslmode=require",
    DIRECT_URL: "postgresql://fixture@academico.example.test/outro?sslmode=require",
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    assert.throws(paymentCreationConfig, { code: "PAGAMENTO_CONFIGURACAO" });
    process.env[name] = previous;
  }
  assert.equal(calls.length, 0);

  response = approved;
  const paid = await processPayment(pedido.clienteId, pedido.id, { iniciarPix: true }, randomUUID());
  assert.equal(paid.pedido.statusPagamento, "APROVADO");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(JSON.parse(calls[0].init.body).payer.email, "test_user_br@testuser.com");
  await processPayment(pedido.clienteId, pedido.id, { iniciarPix: true }, randomUUID());
  assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
});

test("pagador real é obrigatório; fixtures só funcionam em test", () => {
  assert.deepEqual(parsePayment({ payer }, "PIX"), { payer });
  for (const email of [undefined, "", "sem-email", "a@testuser.com", "a@example.com", "a@b.com\r\nX: y"]) {
    assert.throws(() => parsePayment({ payer: { email } }, "PIX"), { status: 422 });
  }
  assert.throws(() => parsePayment({ payer: { ...payer, first_name: "APRO" } }, "PIX"), { status: 422 });
  assert.throws(sandboxPixInput, { status: 422 }); assert.throws(sandboxCardEmail, { status: 422 });
  setMode("test");
  assert.equal(sandboxPixInput().payer.first_name, "APRO");
  assert.equal(sandboxCardEmail(), "test@testuser.com");
  assert.throws(() => parsePayment({ payer }, "PIX"), { status: 422 });
});

test("Pix aceita ausência de live_mode e rejeita ambiente explícito incompatível e valores/vínculo/moeda divergentes", () => {
  const approved = remote("processed", "accredited");
  assert.equal(normalizeOrder(approved, pedido).localStatus, "APROVADO");
  assert.equal(normalizeOrder({ ...approved, live_mode: true }, pedido).localStatus, "APROVADO");
  for (const mismatch of [{ live_mode: false }, { live_mode: null }, { live_mode: "true" }, { live_mode: 1 },
    { total_amount: "0.01" }, { external_reference: randomUUID() }, { currency: "USD" }, { country_code: "ARG" }]) {
    assert.throws(() => normalizeOrder({ ...approved, ...mismatch }, pedido));
  }
  process.env.MERCADO_PAGO_AMBIENTE = "test";
  assert.throws(() => normalizeOrder({ ...approved, live_mode: true }, pedido));
  assert.equal(normalizeOrder({ ...approved, live_mode: false }, pedido).localStatus, "APROVADO");
  assert.equal(normalizeOrder({ ...approved, live_mode: undefined }, pedido).localStatus, "APROVADO");
});

test("cartão mantém exatamente a validação anterior de live_mode em ambos os ambientes", () => {
  const cardOrder = { ...pedido, formaPagamento: "CARTAO" };
  const approved = remote("processed", "accredited", "visa");
  for (const environment of ["test", "production"]) {
    setMode(environment);
    for (const live_mode of [undefined, null, false, true, "true", "false", 0, 1]) {
      const previousRuleAccepts = environment === "production" ? live_mode === true : live_mode === undefined || live_mode === false;
      const normalize = () => normalizeOrder({ ...approved, live_mode }, cardOrder);
      if (previousRuleAccepts) assert.equal(normalize().localStatus, "APROVADO");
      else assert.throws(normalize, { code: "RESPOSTA_INVALIDA" });
    }
  }
});

test("Pix sem live_mode continua exigindo identificadores, transação única, valores, método e aprovação remota", () => {
  const approved = remote("processed", "accredited");
  assert.throws(() => normalizeOrder(approved, pedido, "ORDdifferent000000000001"));
  for (const mismatch of [{ id: "invalid" }, { type: "other" }, { external_reference: undefined }, { total_amount: "0.01" },
    { transactions: undefined }, { transactions: { payments: [] } },
    { transactions: { payments: [approved.transactions.payments[0], approved.transactions.payments[0]] } }]) {
    assert.throws(() => normalizeOrder({ ...approved, ...mismatch }, pedido), { code: "RESPOSTA_INVALIDA" });
  }
  for (const mismatch of [{ amount: "0.01" }, { payment_method: { id: "visa", type: "credit_card" } },
    { payment_method: { id: "pix", type: "credit_card" } }]) {
    assert.throws(() => normalizeOrder({ ...approved, transactions: { payments: [{ ...approved.transactions.payments[0], ...mismatch }] } }, pedido));
  }
  const unconfirmed = { ...approved, transactions: { payments: [{ ...approved.transactions.payments[0], status: "action_required", status_detail: "waiting_transfer" }] } };
  assert.equal(normalizeOrder(unconfirmed, pedido).localStatus, "PENDENTE");
});

test("resposta Pix perdida recupera por busca e GET sem live_mode, sem segunda criação", async t => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") throw new Error("Resposta de criação perdida");
    return Response.json(url.includes("?") ? { data: [remote("processed", "accredited")] } : remote("processed", "accredited"));
  });
  const pending = await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
  assert.equal(pending.tentativa.podeTentarNovamente, false);
  const attempt = memory.rows("tentativaPagamento")[0];
  assert.equal(attempt.orderId, null);
  await prisma.tentativaPagamento.update({ where: { id: attempt.id }, data: { bloqueadaAte: null, reconciliadaEm: new Date(0) } });
  const recovered = await processPayment(pedido.clienteId, pedido.id);
  assert.equal(recovered.pedido.statusPagamento, "APROVADO");
  assert.equal(recovered.pedido.liberadoParaPreparo, true);
  assert.equal(memory.rows("tentativaPagamento")[0].orderId, orderId);
  assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
  assert.equal(calls.filter(call => call.init.method === undefined).length, 2);
});

for (const environment of ["test", "production"]) {
  test(`Pix ${environment} sem live_mode: pendente com QR, idempotência e consulta até aprovação`, async () => {
    setMode(environment);
    const input = { payer: environment === "test" ? { email: "test@testuser.com" } : payer };
    response = remote("action_required", "waiting_transfer");
    response.transactions.payments[0].payment_method.qr_code = "unit-pix-code-from-mocked-provider";
    const key = randomUUID();
    const pending = await processPayment(pedido.clienteId, pedido.id, input, key);
    assert.equal(pending.pedido.statusPagamento, "PENDENTE");
    assert.equal(pending.pedido.liberadoParaPreparo, false);
    assert.equal(pending.tentativa.qrCode, "unit-pix-code-from-mocked-provider");
    assert.equal(pending.tentativa.podeTentarNovamente, false);
    await Promise.all([processPayment(pedido.clienteId, pedido.id, input, key), processPayment(pedido.clienteId, pedido.id, input, randomUUID())]);
    response = remote("processed", "accredited");
    await prisma.tentativaPagamento.updateMany({ where: { pedidoId: pedido.id }, data: { reconciliadaEm: new Date(0) } });
    const approved = await processPayment(pedido.clienteId, pedido.id);
    assert.equal(approved.pedido.statusPagamento, "APROVADO");
    assert.equal(approved.pedido.liberadoParaPreparo, true);
    assert.equal(memory.rows("tentativaPagamento").length, 1);
    assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
  });
  test(`worker Pix ${environment} recupera Order assíncrona sem live_mode sem criar cobrança`, async () => {
    setMode(environment);
    const input = { payer: environment === "test" ? { email: "test@testuser.com" } : payer };
    response = { ...remote(), transactions: undefined };
    await processPayment(pedido.clienteId, pedido.id, input, randomUUID());
    const attempt = memory.rows("tentativaPagamento")[0];
    assert.equal(attempt.orderId, orderId);
    response = remote("processed", "accredited");
    await prisma.tentativaPagamento.update({ where: { id: attempt.id }, data: { reconciliadaEm: null } });
    const batch = await reconciliationBatch();
    assert.equal(batch.tentativasConsultadas, 1);
    assert.equal((await paymentView(pedido.clienteId, pedido.id)).pedido.liberadoParaPreparo, true);
    assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
    assert.equal(calls.filter(call => call.init.method === undefined).length, 1);
  });
}

for (const transactions of [undefined, null, {}, { payments: [] }, { payments: null }]) {
  test(`Order assíncrona ${JSON.stringify(transactions)} persiste ID e consulta sem nova cobrança`, async () => {
    response = { ...remote(), transactions };
    const key = randomUUID();
    const pending = await processPayment(pedido.clienteId, pedido.id, { payer }, key);
    assert.equal(pending.pedido.liberadoParaPreparo, false);
    const attempt = memory.rows("tentativaPagamento")[0];
    assert.equal(attempt.orderId, orderId); assert.equal(attempt.encerrada, false);
    assert.equal(attempt.metodoExterno, "pix"); assert.equal(attempt.statusLocal, "PENDENTE");
    assert.deepEqual(JSON.parse(calls[0].init.body).payer, payer);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${privateKey}`);
    await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
    assert.equal(memory.rows("tentativaPagamento").length, 1);
    response = remote("processed", "accredited");
    await reconcileAttempt(attempt.id);
    const approved = await paymentView(pedido.clienteId, pedido.id);
    assert.equal(approved.pedido.statusPagamento, "APROVADO"); assert.equal(approved.pedido.liberadoParaPreparo, true);
    assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
    assert.equal(calls[0].init.headers["X-Idempotency-Key"], attempt.chaveProvedor);
  });
}

test("resposta sem transação nunca aprova e payload malformado não é tratado como assíncrono", () => {
  for (const state of [["processed", "accredited"], ["failed", "failed"], ["action_required", "pending_challenge"]]) {
    assert.throws(() => normalizeOrder({ ...remote(...state), transactions: undefined }, pedido));
  }
  for (const transactions of [[], "invalid", { payments: {} }, { payments: [{}, {}] }]) {
    assert.throws(() => normalizeOrder({ ...remote(), transactions }, pedido));
  }
});

test("Pix automático sem dados reais é recusado antes de reservar/criar cobrança", async () => {
  await assert.rejects(processPayment(pedido.clienteId, pedido.id, { iniciarPix: true }, randomUUID()), { status: 422 });
  assert.equal(calls.length, 0); assert.equal(memory.rows("tentativaPagamento").length, 0);
});

test("cartão em produção é bloqueado pela API antes de reservar ou enviar a cobrança", async t => {
  await prisma.pedido.update({ where: { id: pedido.id }, data: { formaPagamento: "CARTAO" } });
  const body = { payer, card: { token: "unit_token_not_real_123456", payment_method_id: "visa", payment_type_id: "credit_card", installments: 1 } };
  const token = "s".repeat(43);
  const findSession = prisma.sessao.findUnique;
  prisma.sessao.findUnique = async ({ where }) => {
    assert.equal(where.tokenHash, tokenHash(token));
    return { expiraEm: new Date(Date.now() + 10000), cliente: { id: pedido.clienteId, telefoneVerificado: true } };
  };
  t.after(() => { prisma.sessao.findUnique = findSession; });
  const origin = "https://checkout.test";
  const result = await paymentPost(new Request(`${origin}/api/pedidos/${pedido.id}/pagamento`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json",
      Cookie: `${sessionCookieName()}=${token}`, "Idempotency-Key": randomUUID() },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: pedido.id }) });
  assert.equal(result.status, 503);
  assert.equal((await result.json()).erro, "CARTAO_INDISPONIVEL");
  assert.equal(calls.length, 0);
  assert.equal(memory.rows("tentativaPagamento").length, 0);
  assert.equal(memory.rows("pedido")[0].statusPagamento, "PENDENTE");
});

test("cartão anterior continua reconciliável sem nova cobrança", async () => {
  await prisma.pedido.update({ where: { id: pedido.id }, data: { formaPagamento: "CARTAO" } });
  await prisma.tentativaPagamento.create({ data: {
    pedidoId: pedido.id, orderId, statusLocal: "PENDENTE", metodoExterno: "visa", tipoMetodoExterno: "credit_card",
  } });
  response = remote("processed", "accredited", "visa");
  await prisma.tentativaPagamento.updateMany({ where: { pedidoId: pedido.id }, data: { reconciliadaEm: new Date(0) } });
  const result = await processPayment(pedido.clienteId, pedido.id);
  assert.equal(result.pedido.statusPagamento, "APROVADO");
  assert.equal(memory.rows("tentativaPagamento").length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, undefined);
});

test("pedido em dinheiro usa subtotal na retirada, persiste taxa zero, valida troco e mantém a chave", async t => {
  const product = products[0];
  const clienteId = randomUUID();
  const key = randomUUID();
  const total = product.priceInCents;
  const body = { tipo: "RETIRADA", itens: [{ productId: product.id, quantity: 1 }],
    formaPagamento: "DINHEIRO", precisaTroco: true, trocoParaCentavos: total + 100 };
  let saved;
  const find = prisma.pedido.findUnique;
  const create = prisma.pedido.create;
  prisma.pedido.findUnique = async ({ select }) => {
    assert.equal(select.taxaEntregaCentavos, true);
    return saved ?? null;
  };
  prisma.pedido.create = async ({ data, select }) => {
    assert.equal(select.taxaEntregaCentavos, true);
    assert.equal(data.taxaEntregaCentavos, 0);
    assert.equal(data.totalCentavos, data.subtotalCentavos);
    assert.equal(saved, undefined);
    saved = { ...data, id: randomUUID(), itens: data.itens.create };
    return saved;
  };
  t.after(() => { prisma.pedido.findUnique = find; prisma.pedido.create = create; });
  await assert.rejects(criarPedido(clienteId, key, { ...body, trocoParaCentavos: total - 1 }), { code: "TROCO_INSUFICIENTE" });
  const first = await criarPedido(clienteId, key, body);
  const replay = await criarPedido(clienteId, key, body);
  assert.equal(first.created, true);
  assert.equal(first.pedido.totalCentavos, total);
  assert.equal(first.pedido.trocoParaCentavos, total + 100);
  assert.equal(replay.created, false);
  assert.equal(replay.pedido.id, first.pedido.id);
  assert.equal(calls.length, 0);
});

test("timeout em produção conserva chave/payload e bloqueia nova cobrança", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("timeout"); });
  const key = randomUUID();
  const pending = await processPayment(pedido.clienteId, pedido.id, { payer }, key);
  assert.equal(pending.tentativa.podeTentarNovamente, false);
  assert.equal(pending.pedido.liberadoParaPreparo, false);
  await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
  assert.equal(memory.rows("tentativaPagamento").length, 1);
  await assert.rejects(processPayment(pedido.clienteId, pedido.id, { payer: { email: "outro@dominio.com.br" } }, key), { code: "IDEMPOTENCIA_CONFLITO" });
});

test("Order assíncrona não pode trocar método reservado nem regredir uma aprovação", async () => {
  response = { ...remote(), transactions: undefined };
  await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
  const attempt = memory.rows("tentativaPagamento")[0];
  response = remote("processed", "accredited", "visa");
  await assert.rejects(reconcileAttempt(attempt.id));
  assert.equal((await paymentView(pedido.clienteId, pedido.id)).pedido.liberadoParaPreparo, false);
  await prisma.tentativaPagamento.update({ where: { id: attempt.id }, data: { bloqueadaAte: null } });
  response = remote("processed", "accredited");
  await reconcileAttempt(attempt.id);
  response = { ...remote(), transactions: undefined };
  await reconcileAttempt(attempt.id);
  const view = await paymentView(pedido.clienteId, pedido.id);
  assert.equal(view.pedido.statusPagamento, "APROVADO");
  assert.equal(view.pedido.liberadoParaPreparo, true);
  assert.equal(view.tentativa.podeTentarNovamente, false);
});

test("resposta live incompatível permanece incerta sem autorizar nova tentativa", async () => {
  response = { ...remote("processed", "accredited"), live_mode: false };
  const result = await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
  assert.equal(result.pedido.statusPagamento, "PENDENTE");
  assert.equal(result.pedido.liberadoParaPreparo, false);
  assert.equal(result.tentativa.podeTentarNovamente, false);
  assert.equal(result.tentativa.codigoErro, "RESPOSTA_INVALIDA");
});

test("webhook de produção só libera após assinatura e consulta autenticada", async () => {
  await processPayment(pedido.clienteId, pedido.id, { payer }, randomUUID());
  const ts = String(Date.now()), requestId = "unit-production-hook";
  const manifest = `id:${orderId};request-id:${requestId};ts:${ts};`;
  const signature = createHmac("sha256", process.env.MERCADO_PAGO_WEBHOOK_SECRET).update(manifest).digest("hex");
  const request = hash => new Request(`https://app.invalid/api/webhooks/mercado-pago?data.id=${orderId}&type=order`, {
    method: "POST", headers: { "content-type": "application/json", "x-request-id": requestId, "x-signature": `ts=${ts},v1=${hash}` },
    body: JSON.stringify({ type: "order", data: { id: orderId, status: "processed" } }),
  });
  const jobs = [];
  assert.equal((await receiveOrderWebhook(request("0".repeat(64)), job => jobs.push(job))).status, 401);
  assert.equal((await receiveOrderWebhook(request(signature), job => jobs.push(job))).status, 200);
  assert.equal((await paymentView(pedido.clienteId, pedido.id)).pedido.liberadoParaPreparo, false);
  response = remote("processed", "accredited");
  await jobs[0]();
  assert.equal((await paymentView(pedido.clienteId, pedido.id)).pedido.liberadoParaPreparo, true);
});

test("configuração pública não expõe token nem inventa pagador em produção", async t => {
  const original = prisma.sessao.findUnique;
  prisma.sessao.findUnique = t.mock.fn(async () => ({ expiraEm: new Date(Date.now() + 60000), cliente: { id: pedido.clienteId, telefoneVerificado: true } }));
  t.after(() => { prisma.sessao.findUnique = original; });
  const result = await configRoute(new Request("https://app.invalid/api/pagamentos/config", { headers: { cookie: `${sessionCookieName()}=${"a".repeat(43)}` } }));
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.deepEqual(data, { publicKey, ambiente: "production", payerEmail: null });
  assert.equal(JSON.stringify(data).includes(privateKey), false);
});

test("pedido criado, recusado, estornado ou contestado não autoriza preparo", () => {
  for (const method of [null, "PIX", "CARTAO", "DINHEIRO"]) {
    for (const status of [null, "PENDENTE", "RECUSADO", "CANCELADO", "ESTORNADO", "ESTORNADO_PARCIAL", "CONTESTADO"]) {
      assert.equal(canPrepare(method, status), method === "DINHEIRO" && status === "PENDENTE");
    }
  }
  assert.equal(canPrepare("PIX", "APROVADO"), true); assert.equal(canPrepare("CARTAO", "APROVADO"), true);
  assert.equal(canPrepare("DINHEIRO", "APROVADO"), true);
});
