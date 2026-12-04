import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { prisma } from "../src/lib/prisma.ts";
import { hashAdminPassword } from "../src/server/admin/password.ts";
import { newToken, tokenHash, sessionCookieName } from "../src/server/auth/session.ts";
import { createReceipt } from "../src/server/pedidos/receipt.ts";
import { criarPedido } from "../src/server/pedidos/service.ts";
import { GET as profile } from "../src/app/api/perfil/route.ts";
import { GET as receipt } from "../src/app/api/pedidos/[id]/comprovante/route.ts";
import { GET, POST, DELETE } from "../src/app/api/admin/[resource]/route.ts";

const url = new URL(process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.port !== "5433" ||
    !/^lf_auth_test_[a-f0-9]{24}$/.test(url.pathname.slice(1)) || url.pathname.slice(1) !== process.env.AUTH_TEST_DATABASE) {
  throw new Error("Use banco isolado.");
}
const password = "senha de teste sem acesso externo";
let client, other, empty, adminCookie;
async function buyer(nome, suffix) {
  const telefone = "+559299000" + suffix;
  const cliente = await prisma.cliente.create({ data: { nome, telefone, telefoneVerificado: true } });
  const token = newToken();
  const session = await prisma.sessao.create({ data: { tokenHash: tokenHash(token), clienteId: cliente.id, expiraEm: new Date(Date.now() + 3600000) } });
  return { ...cliente, session, cookie: `${sessionCookieName()}=${token}` };
}
function req(path, { cookie, body, method = body ? "POST" : "GET", origin = "http://localhost" } = {}) {
  return new Request(`http://localhost${path}`, { method, headers: {
    ...(cookie ? { cookie } : {}), ...(method !== "GET" ? { origin, "content-type": "application/json" } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
function admin(resource, options = {}, query = "") {
  const context = { params: Promise.resolve({ resource }) };
  const handler = options.method === "DELETE" ? DELETE : options.body ? POST : GET;
  return handler(req(`/api/admin/${resource}${query}`, options), context);
}
const getPdf = (id, cookie) => receipt(req(`/api/pedidos/${id}/comprovante`, { cookie }), { params: Promise.resolve({ id }) });
const action = (id, acao, anterior, cookie = adminCookie) => admin("pedido", { cookie, body: { id, acao, anterior, confirmado: true } });
async function order(customer, method, tipo = "RETIRADA") {
  const result = await criarPedido(customer.id, randomUUID(), {
    tipo, formaPagamento: method, itens: [{ productId: "ovo-coberto", quantity: 2 }],
    ...(method === "DINHEIRO" ? { precisaTroco: false } : {}),
    ...(tipo === "ENTREGA" ? { endereco: { postalCode: "69000000", street: "Rua fixture", number: "1", neighborhood: "Bairro", city: "Manaus", state: "AM" } } : {}),
  });
  return result.pedido;
}

before(async () => {
  client = await buyer("Luís Açucena", "0001");
  other = await buyer("Outra conta", "0002");
  empty = await buyer("Conta vazia", "0003");
  await prisma.administrador.create({ data: { login: "gerente", senhaHash: await hashAdminPassword(password) } });
});
after(() => prisma.$disconnect());

test("admin autentica separadamente, com limite de tentativas e origem válida", async () => {
  assert.equal((await admin("clientes", { cookie: client.cookie })).status, 401);
  assert.equal((await admin("sessao", { body: { login: "gerente", senha: password }, origin: "https://outro.invalid" })).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await admin("sessao", { body: { login: "gerente", senha: "incorreta" } })).status, 401);
  assert.equal((await admin("sessao", { body: { login: "gerente", senha: password } })).status, 429);
  await prisma.limiteAdmin.updateMany({ data: { expiraEm: new Date(0) } });
  const result = await admin("sessao", { body: { login: "gerente", senha: password } });
  assert.equal(result.status, 200);
  const cookie = result.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  adminCookie = cookie.split(";")[0];
  assert.equal((await admin("sessao", { cookie: adminCookie })).status, 200);
  assert.equal((await profile(req("/api/perfil", { cookie: adminCookie }))).status, 401);
});

test("perfil tem total por conta, paginação e isolamento, incluindo Pix retomável", async () => {
  const first = await order(client, "DINHEIRO");
  const second = await order(client, "PIX", "ENTREGA");
  await order(other, "DINHEIRO");
  await prisma.tentativaPagamento.create({ data: { pedidoId: second.id, chaveCliente: randomUUID(), chaveProvedor: randomUUID(), requisicaoHash: "a".repeat(64) } });
  const history = (cookie, query = "") => profile(req(`/api/perfil${query}`, { cookie }));
  assert.equal((await history()).status, 401);
  const page = await history(client.cookie, "?limite=1");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const body = await page.json();
  assert.equal(body.totalPedidos, 2);
  assert.deepEqual(body.cliente, { nome: client.nome, telefone: client.telefone, telefoneVerificado: true });
  assert.equal(body.pedidos[0].id, second.id);
  assert.equal(body.pedidos[0].retomarPix, true);
  assert.equal(body.pedidos[0].taxaEntregaCentavos, 300);
  assert.equal(body.pedidos[0].itens[0].precoUnitarioCentavos, 10);
  assert.equal(body.pedidos[0].endereco, undefined);
  assert.equal((await (await history(client.cookie, `?limite=1&cursor=${body.proximoCursor}`)).json()).pedidos[0].id, first.id);
  assert.equal((await history(other.cookie, `?cursor=${second.id}`)).status, 400);
  assert.deepEqual((await (await history(empty.cookie)).json()).pedidos, []);
  await prisma.sessao.update({ where: { id: empty.session.id }, data: { expiraEm: new Date(0) } });
  assert.equal((await history(empty.cookie)).status, 401);
});

test("dinheiro sai para preparo pendente e recebe confirmação concorrente uma única vez", async () => {
  const cash = await order(client, "DINHEIRO");
  assert.equal(cash.liberadoParaPreparo, true);
  assert.equal((await getPdf(cash.id, client.cookie)).status, 409);
  assert.equal((await action(cash.id, "avancar", cash.status, client.cookie)).status, 401);
  assert.equal((await action(cash.id, "receber")).status, 409);
  const progression = await Promise.all([action(cash.id, "avancar", cash.status), action(cash.id, "avancar", cash.status)]);
  assert.deepEqual(progression.map(response => response.status).sort(), [200, 409]);
  assert.equal((await action(cash.id, "avancar", "EM_PREPARACAO")).status, 200);
  assert.equal((await action(cash.id, "avancar", "PRONTO_PARA_RETIRADA")).status, 409);
  const implicit = await admin("pedido", { cookie: adminCookie, body: { id: cash.id, acao: "receber" } });
  assert.equal(implicit.status, 409);
  const results = await Promise.all([action(cash.id, "receber"), action(cash.id, "receber")]);
  assert.deepEqual(results.map(response => response.status), [200, 200]);
  const audit = await prisma.recebimentoDinheiro.findUniqueOrThrow({ where: { pedidoId: cash.id } });
  assert.equal(audit.valorCentavos, cash.totalCentavos);
  assert.equal(audit.anterior, "PENDENTE");
  assert.equal(audit.novo, "APROVADO");
  assert.equal((await getPdf(cash.id, other.cookie)).status, 404);
  const pdf = await getPdf(cash.id, client.cookie);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("content-disposition"), new RegExp(cash.id));
  assert.match(pdf.headers.get("cache-control"), /private, no-store/);
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getTitle(), "Comprovante de pagamento — Lanche Falcão");
  assert.equal((await action(cash.id, "avancar", "PRONTO_PARA_RETIRADA")).status, 200);
  assert.equal((await action(cash.id, "avancar", "RETIRADO")).status, 409);
  assert.equal(await prisma.alteracaoPedido.count({ where: { pedidoId: cash.id } }), 3);
});

test("Pix exige confirmação financeira e segue entrega; não emite em estados inelegíveis", async () => {
  const pix = await order(client, "PIX", "ENTREGA");
  assert.equal((await getPdf(pix.id)).status, 401);
  assert.equal((await action(pix.id, "avancar", pix.status)).status, 409);
  assert.equal((await action(pix.id, "receber")).status, 409);
  const update = statusPagamento => prisma.pedido.update({ where: { id: pix.id }, data: { statusPagamento } });
  for (const status of ["CANCELADO", "RECUSADO", "ESTORNADO", "ESTORNADO_PARCIAL", "CONTESTADO"]) {
    await update(status);
    assert.equal((await getPdf(pix.id, client.cookie)).status, 409);
  }
  await update("APROVADO");
  assert.equal((await getPdf(pix.id, client.cookie)).status, 200);
  assert.equal((await action(pix.id, "avancar", "PEDIDO_RECEBIDO")).status, 200);
  assert.equal((await action(pix.id, "avancar", "EM_PREPARACAO")).status, 200);
  assert.equal((await action(pix.id, "avancar", "PRONTO")).status, 200);
  assert.equal((await action(pix.id, "avancar", "SAIU_PARA_ENTREGA")).status, 200);
  assert.equal((await prisma.pedido.findUniqueOrThrow({ where: { id: pix.id } })).status, "ENTREGUE");
});

test("versão de recuperação consulta pedidos cancelados sem alterar pedidos nem auditoria", async t => {
  const previous = process.env.LF_ADMIN_RECOVERY_READ_ONLY;
  t.after(() => {
    if (previous === undefined) delete process.env.LF_ADMIN_RECOVERY_READ_ONLY;
    else process.env.LF_ADMIN_RECOVERY_READ_ONLY = previous;
  });
  const cancelled = await order(other, "DINHEIRO");
  assert.equal((await action(cancelled.id, "cancelar", cancelled.status)).status, 200);
  process.env.LF_ADMIN_RECOVERY_READ_ONLY = "true";
  const list = await admin("pedidos", { cookie: adminCookie }, "?status=CANCELADO");
  assert.equal(list.status, 200);
  assert.ok((await list.json()).rows.some(row => row.id === cancelled.id && row.status === "CANCELADO"));
  const detail = await admin("pedido", { cookie: adminCookie }, `?id=${cancelled.id}`);
  assert.equal(detail.status, 200);
  const data = await detail.json();
  assert.equal(data.status, "CANCELADO");
  assert.equal(data.statusPagamento, "CANCELADO");
  assert.equal(data.somenteLeitura, true);
  assert.equal(data.alteracoes.length, 1);
  assert.equal((await getPdf(cancelled.id, other.cookie)).status, 409);

  const cash = await order(other, "DINHEIRO");
  const pending = await (await admin("pedido", { cookie: adminCookie }, `?id=${cash.id}`)).json();
  assert.equal(pending.proximo, null);
  assert.equal(pending.podeCancelar, false);
  for (const acao of ["avancar", "cancelar", "receber"]) {
    const result = await action(cash.id, acao, cash.status);
    assert.equal(result.status, 503);
    assert.equal((await result.json()).erro, "ADMIN_SOMENTE_LEITURA");
  }
  assert.equal((await action(cash.id, "avancar", cash.status, other.cookie)).status, 401);
  assert.equal(await prisma.alteracaoPedido.count({ where: { pedidoId: cash.id } }), 0);
  assert.equal(await prisma.recebimentoDinheiro.count({ where: { pedidoId: cash.id } }), 0);
  assert.equal((await prisma.pedido.findUniqueOrThrow({ where: { id: cash.id } })).status, cash.status);
});

test("admin consulta clientes, filtros e vendas; encerra e expira a sessão", async () => {
  const customers = await admin("clientes", { cookie: adminCookie }, "?busca=Lu%C3%ADs");
  assert.equal((await customers.json()).rows[0].id, client.id);
  assert.equal((await (await admin("clientes", { cookie: adminCookie }, "?busca=99000-0001")).json()).rows[0].id, client.id);
  assert.equal((await (await admin("clientes", { cookie: adminCookie }, "?pagina=2")).json()).rows.length, 0);
  const orders = await admin("pedidos", { cookie: adminCookie }, `?cliente=${client.id}&tipo=ENTREGA&statusPagamento=APROVADO`);
  const rows = (await orders.json()).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].formaPagamento, "PIX");
  const cash = await order(client, "DINHEIRO");
  const overview = await (await admin("painel", { cookie: adminCookie })).json();
  assert.equal(overview.clientes, 3);
  assert.equal(overview.vendasPagas, 340);
  assert.equal(overview.vendasHoje, 20);
  assert.equal((await action(cash.id, "cancelar", cash.status)).status, 200);
  assert.equal((await getPdf(cash.id, client.cookie)).status, 409);
  assert.equal((await admin("sessao", { cookie: adminCookie, method: "DELETE" })).status, 200);
  assert.equal((await admin("painel", { cookie: adminCookie })).status, 401);
  const logged = await admin("sessao", { body: { login: "gerente", senha: password } });
  const cookie = logged.headers.get("set-cookie").split(";")[0];
  await prisma.sessaoAdmin.updateMany({ data: { expiraEm: new Date(0) } });
  assert.equal((await admin("pedidos", { cookie })).status, 401);
});

test("PDF paginado aceita acentos sem depender do catálogo ou de data de confirmação antiga", async () => {
  const pdf = await createReceipt({
    id: randomUUID(), cliente: { nome: "João Açucena", telefone: client.telefone },
    tipo: "ENTREGA", formaPagamento: "PIX", criadoEm: new Date(), pagamentoConfirmadoEm: null,
    subtotalCentavos: 5000, taxaEntregaCentavos: 300, totalCentavos: 5300,
    itens: Array.from({ length: 85 }, (_, index) => ({
      nomeProduto: `Pão de queijo • promoção ${index}`, quantidade: 2, precoUnitarioCentavos: 29, subtotalCentavos: 58,
    })),
  });
  assert.ok((await PDFDocument.load(pdf)).getPageCount() >= 3);
});
