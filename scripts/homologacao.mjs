import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

const rootUrl = new URL("../", import.meta.url);
const root = fileURLToPath(rootUrl);
const project = "lanche-falcao-homologacao";
const role = "lanche_homologacao";
const database = "lanche_falcao_homologacao";
const host = "127.0.0.1";
const port = "5543";
const checkoutPort = "3106";
const databaseUrl = `postgresql://${role}@${host}:${port}/${database}`;
const composeArgs = ["compose", "--file", "compose.homologacao.yaml", "--env-file", ".env.homologacao.example", "--project-name", project];
const bridgeOptions = {
  "com.docker.network.bridge.enable_ip_masquerade": "false",
  "com.docker.network.bridge.enable_icc": "false",
};
const mercadoPago = ["MERCADO_PAGO_AMBIENTE", "MERCADO_PAGO_ACCESS_TOKEN", "MERCADO_PAGO_PUBLIC_KEY", "MERCADO_PAGO_WEBHOOK_SECRET", "MERCADO_PAGO_CREDENTIAL_PAIR_SHA256", "MERCADO_PAGO_COLLECTOR_ID"];
const otp = ["INFOBIP_API_BASE_URL", "INFOBIP_API_KEY", "INFOBIP_2FA_APPLICATION_ID", "INFOBIP_2FA_MESSAGE_ID", "INFOBIP_ALLOWED_PHONES", "OTP_RATE_LIMIT_SECRET"];

function readEnv(name) {
  try { return parse(readFileSync(new URL(name, rootUrl))); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`Não foi possível ler ${name}.`);
  }
}

function run(program, args, { env, capture = false } = {}) {
  const result = spawnSync(program, args, { cwd: root, env, encoding: "utf8", stdio: capture ? "pipe" : "inherit" });
  if (result.status !== 0) throw new Error(`Comando local falhou (${program === process.execPath ? "Node" : program}).`);
  return result.stdout?.trim();
}

function docker(args, capture = false) {
  return run("docker", ["--context", "desktop-linux", ...args], { capture });
}

function checkCompose() {
  const endpoint = docker(["context", "inspect", "desktop-linux", "--format", "{{ .Endpoints.docker.Host }}"], true);
  if (endpoint !== "npipe:////./pipe/dockerDesktopLinuxEngine") throw new Error("O contexto Docker não é o Docker Desktop Linux local previsto.");

  const config = JSON.parse(docker([...composeArgs, "config", "--format", "json"], true));
  const postgres = config.services?.postgres;
  const published = postgres?.ports?.[0];
  const volume = postgres?.volumes?.[0];
  const network = config.networks?.banco;
  if (config.name !== project || Object.keys(config.services ?? {}).length !== 1 ||
      postgres?.image !== "postgres:17" || postgres.environment.POSTGRES_DB !== database ||
      postgres.environment.POSTGRES_USER !== role || postgres.environment.POSTGRES_HOST_AUTH_METHOD !== "trust" ||
      postgres.ports.length !== 1 || published.host_ip !== host || String(published.published) !== port || published.target !== 5432 ||
      postgres.volumes.length !== 1 || volume.type !== "volume" || volume.source !== "postgres_homologacao" || volume.target !== "/var/lib/postgresql/data" ||
      config.volumes?.postgres_homologacao?.name !== `${project}_postgres_homologacao` || config.volumes.postgres_homologacao.external ||
      network?.driver !== "bridge" || network.external || network.enable_ipv6 ||
      !Object.entries(bridgeOptions).every(([key, value]) => network.driver_opts?.[key] === value) ||
      Object.keys(postgres.networks ?? {}).join() !== "banco") {
    throw new Error("O Compose não corresponde ao banco, à porta, ao volume e à rede isolados.");
  }
}

async function checkDatabase() {
  const id = docker([...composeArgs, "ps", "-q", "postgres"], true);
  if (!id) throw new Error("O banco dedicado está parado. Execute up primeiro.");
  const [container] = JSON.parse(docker(["inspect", id], true));
  const mapping = container.NetworkSettings?.Ports?.["5432/tcp"];
  const networks = Object.keys(container.NetworkSettings?.Networks ?? {});
  const [network] = JSON.parse(docker(["network", "inspect", `${project}_banco`], true));
  if (container.Config?.Labels?.["com.docker.compose.project"] !== project ||
      mapping?.length !== 1 || mapping[0].HostIp !== host || mapping[0].HostPort !== port ||
      !container.Mounts?.some(mount => mount.Type === "volume" && mount.Name === `${project}_postgres_homologacao` && mount.Destination === "/var/lib/postgresql/data") ||
      networks.join() !== `${project}_banco` || network.Driver !== "bridge" || network.EnableIPv6 ||
      !Object.entries(bridgeOptions).every(([key, value]) => network.Options?.[key] === value) ||
      Object.keys(network.Containers ?? {}).join() !== container.Id) {
    throw new Error("A publicação, o volume ou a rede do contêiner não correspondem à homologação.");
  }

  const sql = "SELECT current_database(), current_user, current_setting('server_version_num'), system_identifier::text FROM pg_catalog.pg_control_system()";
  const internal = docker([...composeArgs, "exec", "-T", "postgres", "psql", "-X", "-qAt", "-U", role, "-d", database, "-c", sql], true);
  // Usa o mesmo driver PostgreSQL do adaptador Prisma, com destino e usuário explícitos.
  const { Client } = createRequire(import.meta.resolve("@prisma/adapter-pg"))("pg");
  const client = new Client({ host, port: Number(port), database, user: role, ssl: false, options: "", connectionTimeoutMillis: 4000 });
  try {
    await client.connect();
    const result = await client.query({ text: sql, rowMode: "array" });
    const row = result.rows[0];
    if (!row || row[0] !== database || row[1] !== role || Math.floor(Number(row[2]) / 10000) !== 17 || row.join("|") !== internal) throw new Error("Identidade divergente.");
  } catch {
    throw new Error("A conexão TCP não pôde ser vinculada ao mesmo PostgreSQL do contêiner. Operação interrompida.");
  } finally { await client.end(); }
  console.log(`Banco confirmado no Docker local e por TCP em ${host}:${port}/${database} (PostgreSQL 17).`);
  const history = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 4000 });
  try {
    await history.connect();
    await history.query("BEGIN READ ONLY");
    const exists = await history.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
    if (!exists.rows[0].present) {
      const tables = await history.query("SELECT count(*)::int AS total FROM pg_tables WHERE schemaname = 'public'");
      if (tables.rows[0].total) throw new Error("Schema sem histórico Prisma.");
      return [];
    }
    const { rows } = await history.query(
      'SELECT migration_name, checksum, finished_at IS NOT NULL AS completed FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY started_at, id',
    );
    return rows;
  } finally { await history.end(); }
}

function checkHistory(rows) {
  const directory = new URL("prisma/migrations/", rootUrl);
  const local = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const applied = new Set(rows.map(row => row.migration_name));
  const problems = [];
  for (const row of rows) {
    if (!local.includes(row.migration_name)) {
      const name = /^\d{14}_[a-z0-9_]+$/.test(row.migration_name) ? row.migration_name : "(nome inválido)";
      problems.push(`Migration aplicada ou iniciada ausente no repositório: ${name}`);
      continue;
    }
    const sql = readFileSync(new URL(`${row.migration_name}/migration.sql`, directory), "utf8");
    const lf = sql.replaceAll("\r\n", "\n");
    const hashes = [sql, lf, lf.replaceAll("\n", "\r\n")].map(content => createHash("sha256").update(content).digest("hex"));
    if (!row.completed || !hashes.includes(row.checksum)) problems.push(`Migration incompleta ou checksum divergente: ${row.migration_name}`);
  }
  if (rows.some((row, index) => row.migration_name !== local[index])) problems.push("O histórico aplicado não é um prefixo do histórico local.");
  const pending = local.filter(name => !applied.has(name));
  if (pending.length) console.log(`Migrations pendentes: ${pending.join(", ")}.`);
  if (problems.length) console.warn(problems.join("\n"));
  return { divergent: problems.length > 0, pending };
}

function childEnv(action, settings, services) {
  const env = {};
  // Oculta os valores dos arquivos que Next.js e Prisma carregam automaticamente.
  for (const file of [".env", ".env.local", ".env.production", ".env.production.local", ".env.development", ".env.development.local", ".env.test", ".env.test.local"]) {
    for (const key of Object.keys(readEnv(file))) env[key] = "";
  }
  for (const key of ["Path", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const key of [...mercadoPago, ...otp, "CRON_SECRET", "MERCADO_PAGO_RECONCILIACAO_SECRET", "MERCADO_PAGO_PRODUCTION_CHARGES_ENABLED", "VERCEL", "VERCEL_ENV"]) env[key] = "";
  Object.assign(env, {
    LF_CLIENT_ORIGIN: "", LF_ADMIN_ORIGIN: "", LF_ADMIN_RECOVERY_READ_ONLY: "",
    MERCADO_PAGO_ACADEMIC_DEMO: "", MERCADO_PAGO_DEMO_DATABASE_SHA256: "",
    DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl, DATABASE_POOL_MAX: "3",
    MERCADO_PAGO_AMBIENTE: "test", NEXT_TELEMETRY_DISABLED: "1", CHECKPOINT_DISABLE: "1",
    NODE_OPTIONS: "", NODE_ENV: action === "dev" ? "development" : "production",
    HOMOLOGACAO_CHECKOUT_ORIGIN: action === "dev" ? `http://${host}:${checkoutPort}` : "",
    NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "localhost,127.0.0.1",
  });
  if (services) {
    const pair = ["test", settings.MERCADO_PAGO_ACCESS_TOKEN?.trim(), settings.MERCADO_PAGO_PUBLIC_KEY?.trim()];
    const expected = createHash("sha256").update(JSON.stringify(pair)).digest("hex");
    if (settings.MERCADO_PAGO_AMBIENTE !== "test" || !pair[1] || !pair[2] ||
        settings.MERCADO_PAGO_CREDENTIAL_PAIR_SHA256?.toLowerCase() !== expected) {
      throw new Error("Configure e confira o par de teste autorizado no arquivo de homologação.");
    }
    for (const key of mercadoPago) env[key] = settings[key]?.trim() ?? "";
    if (otp.some(key => settings[key]?.trim())) {
      if (!otp.every(key => settings[key]?.trim()) || settings.OTP_RATE_LIMIT_SECRET.trim().length < 32) {
        throw new Error("SMS de teste exige configuração completa e destinatários autorizados.");
      }
      for (const key of otp) env[key] = settings[key].trim();
    }
    env.NODE_USE_ENV_PROXY = "";
    env.HTTP_PROXY = "";
    env.HTTPS_PROXY = "";
  }
  return env;
}

async function main() {
  const [action, flag, ...rest] = process.argv.slice(2);
  const services = action === "dev" && flag === "--servicos-de-teste";
  const provision = action === "admin" && /^[a-z0-9][a-z0-9._-]{2,79}$/i.test(flag ?? "");
  if (process.versions.node.split(".")[0] !== "24") throw new Error("Use Node.js 24.x neste terminal.");
  if ((!["up", "check", "migrate", "dev"].includes(action) && !provision) || rest.length || (flag && !services && !provision)) {
    throw new Error("Use: node scripts/homologacao.mjs <up|check|migrate|dev|admin LOGIN>.");
  }
  const settings = readEnv(".env.homologacao.local");
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    if ((process.env[name] && process.env[name] !== databaseUrl) || (settings[name] !== undefined && settings[name] !== databaseUrl)) {
      throw new Error(`${name} não corresponde ao banco dedicado. Remova a variável herdada no terminal e confira o arquivo de homologação.`);
    }
  }
  const env = childEnv(action, settings, services);
  const node = (...args) => run(process.execPath, args, { env });
  checkCompose();
  if (action === "up") docker([...composeArgs, "up", "-d", "--wait", "--no-recreate", "--pull", "never", "postgres"]);
  const { divergent, pending } = checkHistory(await checkDatabase());
  if (action === "dev") {
    if (services && (divergent || pending.length)) throw new Error("Regularize o banco antes de ativar serviços de teste.");
    if (divergent || pending.length) console.warn("Prévia de desenvolvimento somente. O histórico do banco ainda não está regularizado.");
    node("node_modules/next/dist/bin/next", "dev", "--hostname", host, "--port", checkoutPort);
    return;
  }
  if (divergent) throw new Error("Histórico divergente. Nenhuma migration foi executada.");
  if ((action === "check" || provision) && pending.length) throw new Error("Há migrations pendentes. Nenhuma migration foi executada.");
  const prisma = (...args) => node("node_modules/prisma/build/index.js", ...args);
  if (action === "migrate") {
    prisma("migrate", "deploy");
    prisma("migrate", "status");
  }
  if (action !== "up") prisma("migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code");
  if (provision) node("--conditions=react-server", "scripts/provision-admin.mjs", flag);
}

try { await main(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
