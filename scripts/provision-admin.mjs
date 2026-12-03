import { readFileSync } from "node:fs";
import { prisma } from "../src/lib/prisma.ts";
import { hashAdminPassword, validAdminLogin } from "../src/server/admin/password.ts";

try {
  const allowed = "postgresql://lanche_homologacao@127.0.0.1:5543/lanche_falcao_homologacao";
  if (process.env.DATABASE_URL !== allowed || process.env.DIRECT_URL !== allowed) throw new Error("Destino local obrigatório.");
  const login = process.argv[2]?.trim().toLowerCase() ?? "";
  if (!validAdminLogin(login) || process.stdin.isTTY) throw new Error("Informe o login e forneça a senha pelo prompt mascarado.");
  const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  const senhaHash = await hashAdminPassword(password);
  const created = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(301306)::text`;
    if (await tx.administrador.count()) return false;
    await tx.administrador.create({ data: { login, senhaHash } });
    return true;
  });
  if (!created) throw new Error("O primeiro administrador já foi provisionado.");
  console.log("Conta administrativa criada na homologação local.");
} catch {
  console.error("Provisionamento não concluído. Confira o destino da homologação, o login e a senha, ou se a primeira conta já existe.");
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
