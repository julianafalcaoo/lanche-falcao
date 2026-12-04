import { expect, test } from "@playwright/test";

test("Swagger exibe somente a API pública e desabilita todas as requisições por operação", async ({ page }) => {
  const external: string[] = [];
  const api: string[] = [];
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== "http://127.0.0.1:3100") {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname.startsWith("/api/")) {
      api.push(`${request.method()} ${url.pathname}`);
      if (url.pathname !== "/api/openapi") return route.abort();
    }
    return route.continue();
  });

  const response = await page.goto("/docs?url=https://externo.invalid/especificacao");
  expect(response?.headers()["content-security-policy"]).toContain("connect-src 'self'");
  await expect(page.getByRole("heading", { name: "API do Lanche Falcão", exact: false })).toBeVisible();
  const sendOtp = page.getByRole("button", { name: /Solicitar código de verificação por SMS/ });
  await sendOtp.click();
  await expect(page.getByText("SMS solicitado e desafio registrado.")).toBeVisible();
  await expect(page.getByRole("button", { name: /try it out|execute/i })).toHaveCount(0);
  await expect(page.getByText("/api/admin/pedido", { exact: true })).toHaveCount(0);
  await expect(page.getByText("/api/webhooks/mercado-pago", { exact: true })).toHaveCount(0);
  await expect(page.getByText("/api/interno/pagamentos/reconciliar", { exact: true })).toHaveCount(0);
  expect(external).toEqual([]);
  expect(api).toEqual(["GET /api/openapi"]);
  expect((await page.request.get("/docs/assets/oauth2-redirect.html")).status()).toBe(404);
});
