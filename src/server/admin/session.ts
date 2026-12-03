import "server-only";
import { prisma } from "../../lib/prisma.ts";
import { newToken, tokenHash } from "../auth/session.ts";
import { PedidoError } from "../pedidos/validation.ts";
import { validAdminLogin, verifyAdminPassword } from "./password.ts";

const lifetime = 8 * 60 * 60;
const name = () => process.env.NODE_ENV === "production" ? "__Host-lf_admin" : "lf_admin";
function readToken(request: Request) {
  const cookies = (request.headers.get("cookie") ?? "").split(";").map(part => part.trim());
  const prefix = `${name()}=`;
  const matches = cookies.filter(cookie => cookie.startsWith(prefix));
  const value = matches[0]?.slice(prefix.length);
  return matches.length === 1 && value && /^[A-Za-z0-9_-]{43}$/.test(value) ? tokenHash(value) : null;
}

function adminCookie(token = "", maxAge = 0) {
  return `${name()}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

export async function requireAdmin(request: Request) {
  const hash = readToken(request);
  const session = hash ? await prisma.sessaoAdmin.findUnique({
    where: { tokenHash: hash }, select: { expiraEm: true, admin: { select: { id: true, ativo: true } } },
  }) : null;
  if (!session?.admin.ativo || session.expiraEm <= new Date()) {
    throw new PedidoError("ADMIN_NAO_AUTENTICADO", 401, "Entre com uma conta administrativa.");
  }
  return session.admin.id;
}

export async function adminLogin(request: Request, body: unknown) {
  const login = body && typeof body === "object" && "login" in body && typeof body.login === "string" ? body.login.trim().toLowerCase() : "";
  const password = body && typeof body === "object" && "senha" in body && typeof body.senha === "string" ? body.senha : "";
  const invalid = () => new PedidoError("CREDENCIAIS_INVALIDAS", 401, "Login ou senha inválidos.");
  if (!validAdminLogin(login) || !password || Buffer.byteLength(password) > 256) throw invalid();

  await prisma.$transaction(async tx => {
    for (const [key, limit] of [["global", 80], [`login:${tokenHash(login)}`, 5]] as const) {
      const rows = await tx.$queryRaw<{ chave: string }[]>`
        INSERT INTO "LimiteAdmin" ("chave", "quantidade", "expiraEm")
        VALUES (${key}, 1, clock_timestamp() + interval '15 minutes')
        ON CONFLICT ("chave") DO UPDATE SET
          "quantidade" = CASE WHEN "LimiteAdmin"."expiraEm" <= clock_timestamp() THEN 1 ELSE "LimiteAdmin"."quantidade" + 1 END,
          "expiraEm" = CASE WHEN "LimiteAdmin"."expiraEm" <= clock_timestamp() THEN clock_timestamp() + interval '15 minutes' ELSE "LimiteAdmin"."expiraEm" END
        WHERE "LimiteAdmin"."expiraEm" <= clock_timestamp() OR "LimiteAdmin"."quantidade" < ${limit}::int
        RETURNING "chave"`;
      if (!rows.length) throw new PedidoError("LIMITE_ADMIN", 429, "Muitas tentativas. Aguarde antes de tentar novamente.");
    }
  });
  const admin = await prisma.administrador.findUnique({ where: { login }, select: { id: true, ativo: true, senhaHash: true } });
  if (!await verifyAdminPassword(password, admin?.senhaHash) || !admin?.ativo) throw invalid();
  const token = newToken();
  const previous = readToken(request);
  await prisma.$transaction(async tx => {
    if (previous) await tx.sessaoAdmin.deleteMany({ where: { tokenHash: previous } });
    await tx.sessaoAdmin.create({ data: { tokenHash: tokenHash(token), adminId: admin.id, expiraEm: new Date(Date.now() + lifetime * 1000) } });
  });
  return adminCookie(token, lifetime);
}

export async function adminLogout(request: Request) {
  const hash = readToken(request);
  if (hash) await prisma.sessaoAdmin.deleteMany({ where: { tokenHash: hash } });
  return adminCookie();
}
