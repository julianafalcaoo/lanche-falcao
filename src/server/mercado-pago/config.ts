import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { PedidoError } from "../pedidos/validation.ts";

export function academicPaymentDemo() {
  return process.env.MERCADO_PAGO_ACADEMIC_DEMO === "true";
}

function verifyAcademicPreview(environment: string) {
  if (!academicPaymentDemo()) return;
  if (environment !== "test" || process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "preview" ||
      process.env.MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED === "true") {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "A demonstração Pix exige um Preview com pagamentos de teste.");
  }

  // Vincula a demonstração ao banco isolado explicitamente aprovado, sem usar a senha no digest.
  function databaseIdentity(value: string | undefined) {
    if (!value) return null;
    const url = URL.parse(value);
    if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length <= 1) return null;
    return JSON.stringify([url.hostname.toLowerCase().replace(/-pooler(?=\.)/, ""), url.port || "5432", url.pathname]);
  }
  const runtime = databaseIdentity(process.env.DATABASE_URL);
  const direct = process.env.DIRECT_URL?.trim();
  const expected = process.env.MERCADO_PAGO_DEMO_DATABASE_SHA256?.trim().toLowerCase();
  if (!runtime || (direct && databaseIdentity(direct) !== runtime) || createHash("sha256").update(runtime).digest("hex") !== expected) {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "O banco deste Preview não foi aprovado para demonstração Pix.");
  }
}

export function paymentEnvironment(): "test" | "production" {
  const environment = process.env.MERCADO_PAGO_AMBIENTE?.trim();
  if (environment !== "test" && environment !== "production") {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "Ambiente de pagamento indisponível.");
  }
  verifyAcademicPreview(environment);
  return environment;
}

export function paymentConfig() {
  const environment = paymentEnvironment();
  const accessToken = process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
  const publicKey = process.env.MERCADO_PAGO_PUBLIC_KEY?.trim();
  // APP_USR também pode identificar credenciais de teste de Orders: prefixo não prova ambiente.
  // Em produção rejeitamos formatos de teste conhecidos e pares obviamente inválidos.
  if (!accessToken || !publicKey || /\s/.test(accessToken + publicKey) || accessToken === publicKey ||
      (environment === "production" && (!/^APP_USR-[A-Za-z0-9-]{20,}$/.test(accessToken) || !/^APP_USR-[A-Za-z0-9-]{20,}$/.test(publicKey)))) {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "Pagamento indisponível. Tente novamente em instantes.");
  }
  const approved = process.env.MERCADO_PAGO_CREDENTIAL_PAIR_SHA256?.trim() ?? "";
  const deployedProduction = process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production";
  const digest = createHash("sha256").update(JSON.stringify([environment, accessToken, publicKey])).digest();
  if ((environment === "production") !== deployedProduction || !/^[a-f0-9]{64}$/i.test(approved) ||
      !timingSafeEqual(digest, Buffer.from(approved, "hex"))) {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "Pagamento indisponível. Tente novamente em instantes.");
  }
  return { accessToken, publicKey, environment };
}

export function paymentCreationConfig() {
  const config = paymentConfig();
  if (config.environment === "production" &&
      (process.env.MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED !== "true" ||
       !process.env.MERCADO_PAGO_WEBHOOK_SECRET?.trim() || (process.env.CRON_SECRET?.trim().length ?? 0) < 16)) {
    throw new PedidoError("PAGAMENTO_CONFIGURACAO", 503, "Novas cobranças estão indisponíveis.");
  }
  return config;
}
