import { expect, test } from "@playwright/test";

const id = "3f6b2f50-ab59-4dc2-8965-fc578061d802";
const baseOrder = { id, criadoEm: "2026-12-03T16:00:00Z", tipo: "ENTREGA", formaPagamento: "PIX", statusPagamento: "APROVADO",
  status: "PEDIDO_RECEBIDO", totalCentavos: 1200, subtotalCentavos: 900, taxaEntregaCentavos: 300,
  cliente: { nome: "Cliente do modal", telefone: "+5592999999999" } };

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release };
}

test("abre de imediato, prende o foco e restaura filtros, página e posição nos quatro fechamentos", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  const detail = gate();
  const queries: string[] = [];
  await page.route("**/api/admin/**", async route => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname.endsWith("/sessao")) return route.fulfill({ json: { autenticado: true } });
    if (pathname.endsWith("/painel")) return route.fulfill({ json: { vendasPagas: 0, vendasHoje: 0 } });
    if (pathname.endsWith("/pedidos")) {
      queries.push(search);
      return route.fulfill({ json: { more: true, rows: Array.from({ length: 12 }, (_, index) => ({
        ...baseOrder, id: index === 11 ? id : `pedido-${index}`,
      })) } });
    }
    await detail.pending;
    return route.fulfill({ json: { ...baseOrder, itens: [], alteracoes: [], proximo: "EM_PREPARACAO" } });
  });

  await page.goto("/admin");
  await page.getByRole("button", { name: "Pedidos", exact: true }).click();
  const filter = page.getByRole("combobox", { name: /^Tipo/ });
  await filter.selectOption("ENTREGA");
  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  await page.getByRole("button", { name: "Próxima" }).click();
  await expect(page.getByText("Página 2")).toBeVisible();
  await expect.poll(() => queries.at(-1)).toBe("?tipo=ENTREGA&pagina=2");
  const trigger = page.getByRole("button", { name: "Ver pedido" }).last();
  await trigger.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => scrollY);
  expect(scroll).toBeGreaterThan(0);
  await trigger.click();
  const modal = page.getByRole("dialog", { name: "Detalhes do pedido" });
  await expect(modal.getByRole("status")).toHaveText("Carregando pedido…");
  await expect(modal.getByRole("heading", { name: "Detalhes do pedido" })).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe("hidden");
  await page.mouse.move(3, 3);
  await page.mouse.wheel(0, -500);
  expect(await page.evaluate(() => scrollY)).toBe(scroll);
  await page.keyboard.press("Shift+Tab");
  await expect(modal.getByRole("button", { name: "Fechar", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(modal.getByRole("button", { name: "Fechar detalhes do pedido" })).toBeFocused();
  detail.release();

  const closers = [
    () => page.keyboard.press("Escape"),
    () => modal.getByRole("button", { name: "Fechar detalhes do pedido" }).click(),
    () => modal.getByRole("button", { name: "Fechar", exact: true }).click(),
    () => page.mouse.click(2, 2),
  ];
  for (const [index, close] of closers.entries()) {
    await close();
    await expect(modal).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(filter).toHaveValue("ENTREGA");
    await expect(page.getByText("Página 2")).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    if (index < closers.length - 1) {
      await trigger.click();
      await expect(modal).toBeVisible();
    }
  }
  await expect(page.getByRole("heading", { name: "Detalhes do pedido" })).toHaveCount(0);
});

test("rola apenas as informações em celular e mantém cabeçalho e ações acessíveis", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/admin/**", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/sessao")) return route.fulfill({ json: { autenticado: true } });
    if (pathname.endsWith("/painel")) return route.fulfill({ json: { vendasPagas: 0, vendasHoje: 0 } });
    if (pathname.endsWith("/pedidos")) return route.fulfill({ json: { rows: [baseOrder], more: false } });
    return route.fulfill({ json: { ...baseOrder, entregaRua: "Rua longa do teste", entregaNumero: "25",
      itens: Array.from({ length: 18 }, (_, index) => ({ produtoId: `produto-${index}`, nomeProduto: `Produto de teste ${index}`, quantidade: 2, precoUnitarioCentavos: 450 })),
      alteracoes: [], proximo: "EM_PREPARACAO",
    } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Pedidos", exact: true }).click();
  await page.getByRole("button", { name: "Ver pedido" }).click();
  const modal = page.getByRole("dialog", { name: "Detalhes do pedido" });
  await expect(modal.getByText("Rua longa do teste", { exact: false })).toBeVisible();
  const bounds = await modal.boundingBox();
  expect(bounds!.width).toBeGreaterThan(290);
  expect(bounds!.height).toBeGreaterThan(500);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(568);
  const content = modal.getByRole("region", { name: "Informações do pedido" });
  await content.hover();
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => content.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expect(modal.getByRole("heading", { name: "Histórico operacional" })).toBeInViewport();
  await expect(modal.getByRole("button", { name: "Fechar detalhes do pedido" })).toBeInViewport();
  await expect(modal.getByRole("button", { name: "Fechar", exact: true })).toBeInViewport();
  expect(await content.evaluate(node => node.scrollWidth === node.clientWidth)).toBe(true);
});

test("mostra erros e permite recarregar os detalhes e avançar o pedido sem navegar", async ({ page }) => {
  let detailAvailable = false;
  let attempts = 0;
  let dashboardReads = 0;
  const state = () => ({ ...baseOrder, status: attempts === 2 ? "EM_PREPARACAO" : baseOrder.status });
  await page.route("**/api/admin/**", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/sessao")) return route.fulfill({ json: { autenticado: true } });
    if (pathname.endsWith("/painel")) {
      dashboardReads++;
      return route.fulfill({ json: { aguardandoPreparo: attempts === 2 ? 0 : 1, emPreparo: attempts === 2 ? 1 : 0, vendasPagas: 0, vendasHoje: 0 } });
    }
    if (pathname.endsWith("/pedidos")) return route.fulfill({ json: { rows: [state()], more: false } });
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ id, acao: "avancar", anterior: "PEDIDO_RECEBIDO", confirmado: false });
      if (++attempts === 1) return route.fulfill({ status: 409, json: { mensagem: "Não foi possível avançar este pedido." } });
      return route.fulfill({ json: { atualizado: true } });
    }
    if (!detailAvailable) return route.fulfill({ status: 503, json: { mensagem: "Detalhes indisponíveis." } });
    return route.fulfill({ json: { ...state(), itens: [], alteracoes: [], proximo: attempts === 2 ? "PRONTO" : "EM_PREPARACAO" } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Pedidos", exact: true }).click();
  await page.getByRole("button", { name: "Ver pedido" }).click();
  const modal = page.getByRole("dialog", { name: "Detalhes do pedido" });
  await expect(modal.getByRole("alert")).toHaveText("Detalhes indisponíveis.");
  detailAvailable = true;
  await modal.getByRole("button", { name: "Tentar carregar novamente" }).click();
  const advance = modal.getByRole("button", { name: "Em preparo", exact: true });
  await advance.click();
  await expect(modal.getByRole("alert")).toHaveText("Não foi possível avançar este pedido.");
  await advance.click();
  await expect(modal.getByRole("status")).toHaveText("Andamento do pedido atualizado.");
  await expect(modal.getByRole("button", { name: "Pronto", exact: true })).toBeVisible();
  await expect.poll(() => dashboardReads).toBeGreaterThan(1);
  await expect(page).toHaveURL("/admin");
  await modal.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByText("Pago · Em preparo", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Painel" }).click();
  await expect(page.getByText("Em preparo", { exact: true }).locator("..").locator("dd")).toHaveText("1");
});
