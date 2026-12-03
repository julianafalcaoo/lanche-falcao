import { expect, test } from "@playwright/test";

const origin = "http://127.0.0.1:3100";
const id = "3f6b2f50-ab59-4dc2-8965-fc578061d802";
const cliente = { nome: "Cliente de teste", telefone: "+5592999999999", telefoneVerificado: true };
const pedido = { id, criadoEm: "2026-12-03T16:00:00Z", tipo: "ENTREGA", formaPagamento: "PIX",
  status: "PEDIDO_RECEBIDO", statusPagamento: "APROVADO", subtotalCentavos: 10, taxaEntregaCentavos: 300,
  totalCentavos: 310, comprovante: true, retomarPix: false,
  itens: [{ produtoId: "ovo-coberto", nomeProduto: "Ovo coberto", quantidade: 1, precoUnitarioCentavos: 10 }],
};
for (const width of [320, 768, 1440]) {
  test(`perfil mostra histórico e acesso ao PDF em ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/auth/me") return route.fulfill({ json: { autenticado: true, checkoutScope: "a".repeat(64), cliente } });
      if (url.pathname === "/api/perfil") return route.fulfill({ json: { cliente, totalPedidos: 1, pedidos: [pedido], proximoCursor: null } });
      if (url.pathname.startsWith("/api/")) return route.abort();
      return route.continue();
    });
    await page.goto("/perfil");
    await expect(page.getByText("Telefone verificado", { exact: false })).toBeVisible();
    await expect(page.getByText(/Pedidos registrados: 1/)).toBeVisible();
    await page.getByText("Ver detalhes", { exact: true }).click();
    await expect(page.getByText(/Ovo coberto/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Baixar comprovante PDF" })).toHaveAttribute("href", `/api/pedidos/${id}/comprovante`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("retomada pelo perfil reaproveita a tentativa e o vencimento do Pix", async ({ page }) => {
  const writes: unknown[] = [];
  const pending = { ...pedido, statusPagamento: "PENDENTE", retomarPix: true, comprovante: false };
  const attempt = { id: "tentativa-local", aguardando: true, podeTentarNovamente: false,
    qrCode: "pix-fixture", pixExpiraEm: "2026-12-03T16:30:00Z", codigoErro: null };
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { autenticado: true, checkoutScope: "a".repeat(64), cliente } });
    if (url.pathname === "/api/perfil") return route.fulfill({ json: { cliente, totalPedidos: 1, pedidos: [pending], proximoCursor: null } });
    if (url.pathname === "/api/pagamentos/config") return route.fulfill({ json: { ambiente: "test" } });
    if (url.pathname === `/api/pedidos/${id}/pagamento`) {
      if (route.request().method() === "POST") writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { pedido: pending, serverTime: "2026-12-03T16:25:00Z", tentativa: attempt } });
    }
    if (url.pathname.startsWith("/api/")) return route.abort();
    return route.continue();
  });
  await page.goto("/perfil");
  await page.getByRole("link", { name: "Retomar Pix" }).click();
  await expect(page).toHaveURL(`/perfil/pedidos/${id}/pagamento`, { timeout: 15000 });
  await expect(page.getByLabel("Pix Copia e Cola")).toHaveValue("pix-fixture");
  await expect(page.locator("time")).toHaveText(/0[45]:\d{2}/);
  await expect(page.getByRole("button", { name: "Gerar Pix", exact: true })).toHaveCount(0);
  expect(writes.every(body => JSON.stringify(body) === '{"consultar":true}')).toBe(true);
});

test("admin pede confirmação explícita e atualiza o estado ao receber dinheiro", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  let authenticated = false;
  let paid = false;
  const updates: unknown[] = [];
  let allowPayment!: () => void;
  const payment = new Promise<void>(resolve => { allowPayment = resolve; });
  let dashboardReads = 0;
  const cash = { ...pedido, formaPagamento: "DINHEIRO", status: "SAIU_PARA_ENTREGA", cliente, precisaTroco: true,
    trocoParaCentavos: 1000, entregaRua: "Rua fixture", alteracoes: [] };
  const state = () => ({ ...cash, statusPagamento: paid ? "APROVADO" : "PENDENTE" });
  await page.route("**/*", async route => {
    const { origin: target, pathname } = new URL(route.request().url());
    if (target !== origin) return route.abort();
    if (!pathname.startsWith("/api/")) return route.continue();
    if (pathname === "/api/admin/sessao" && route.request().method() === "POST") {
      authenticated = true;
      return route.fulfill({ json: { autenticado: true } });
    }
    if (!authenticated) return route.fulfill({ status: 401, json: { erro: "ADMIN_NAO_AUTENTICADO" } });
    if (pathname === "/api/admin/painel") {
      dashboardReads++;
      return route.fulfill({ json: { pedidosHoje: 1, aguardandoPreparo: 0, emPreparo: 0, concluidos: 0, clientes: 1, vendasPagas: paid ? 310 : 0, vendasHoje: paid ? 310 : 0 } });
    }
    if (pathname === "/api/admin/pedidos") return route.fulfill({ json: { rows: [state()], more: false } });
    if (pathname === "/api/admin/pedido" && route.request().method() === "POST") {
      updates.push(route.request().postDataJSON());
      await payment;
      paid = true;
      return route.fulfill({ json: { atualizado: true } });
    }
    if (pathname === "/api/admin/pedido") return route.fulfill({ json: { ...state(), podeReceber: !paid, proximo: paid ? "ENTREGUE" : null } });
    return route.abort();
  });
  await page.goto("/admin");
  await page.getByLabel("Login", { exact: true }).fill("gerente");
  await page.getByLabel("Senha", { exact: true }).fill("fixture local");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByRole("button", { name: "Pedidos", exact: true }).click();
  await page.getByRole("button", { name: "Ver pedido" }).click();
  const modal = page.getByRole("dialog", { name: "Detalhes do pedido" });
  await modal.getByRole("button", { name: "Confirmar recebimento" }).click();
  await expect(modal.getByRole("button", { name: "Voltar" })).toBeFocused();
  expect(updates).toHaveLength(0);
  const beforePayment = dashboardReads;
  await modal.getByRole("button", { name: "Sim, recebi o valor" }).click();
  await expect(modal.getByRole("status")).toHaveText("Atualizando pedido…");
  const yes = modal.getByRole("button", { name: "Sim, recebi o valor" });
  await expect(yes).toBeDisabled();
  await expect(modal.getByRole("button", { name: "Fechar", exact: true })).toBeDisabled();
  await expect(modal.getByRole("button", { name: "Fechar detalhes do pedido" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.mouse.click(2, 2);
  await expect(modal).toBeVisible();
  await expect.poll(() => updates.length).toBe(1);
  allowPayment();
  await expect(modal.getByRole("button", { name: "Concluído (entrega)", exact: true })).toBeVisible();
  await expect(modal.getByRole("status")).toHaveText("Recebimento em dinheiro confirmado.");
  expect(updates).toEqual([{ id, acao: "receber", anterior: "SAIU_PARA_ENTREGA", confirmado: true }]);
  expect(dashboardReads).toBeGreaterThan(beforePayment);
  await modal.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByText(/^Pago ·/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
