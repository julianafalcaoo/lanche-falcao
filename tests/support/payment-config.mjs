import { createHash } from "node:crypto";

export function usePaymentFixture(t, initial = "test", privateKey = "unit-access", publicKey = "unit-public") {
  const keys = ["MERCADO_PAGO_AMBIENTE", "MERCADO_PAGO_ACCESS_TOKEN", "MERCADO_PAGO_PUBLIC_KEY",
    "MERCADO_PAGO_CREDENTIAL_PAIR_SHA256", "MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED",
    "MERCADO_PAGO_COLLECTOR_ID", "VERCEL", "VERCEL_ENV", "CRON_SECRET"];
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  function mode(environment) {
    Object.assign(process.env, {
      MERCADO_PAGO_AMBIENTE: environment,
      MERCADO_PAGO_ACCESS_TOKEN: privateKey,
      MERCADO_PAGO_PUBLIC_KEY: publicKey,
      MERCADO_PAGO_CREDENTIAL_PAIR_SHA256: createHash("sha256").update(JSON.stringify([environment, privateKey, publicKey])).digest("hex"),
      MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED: "true",
      MERCADO_PAGO_COLLECTOR_ID: "",
      VERCEL: environment === "production" ? "1" : "",
      VERCEL_ENV: environment === "production" ? "production" : "",
      CRON_SECRET: "test-cron-secret-isolated",
    });
  }
  mode(initial);
  return mode;
}
