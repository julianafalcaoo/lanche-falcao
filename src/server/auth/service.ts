import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "../../lib/prisma.ts";
import { normalizarTelefoneBrasileiro } from "../../lib/telefone.ts";
import { solicitarOtp, verificarOtp, OtpError } from "../infobip/otp.ts";
import { newToken, tokenHash, SESSION_SECONDS } from "./session.ts";
import { assertOtpAccess } from "./otp-access.ts";
import { reserveOtpQuota } from "./otp-rate-limit.ts";

const MAX_WRONG_PINS = 5;
const OTP_VALIDITY_MS = 5 * 60 * 1000;

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function solicitarDesafio(nome: unknown, value: unknown, request?: Request) {
  if (typeof nome !== "string" || !nome.trim() || nome.trim().length > 100 || /[\x00-\x1f\x7f]/.test(nome)) {
    throw new AuthError("NOME_INVALIDO", 422, "Informe um nome entre 1 e 100 caracteres.");
  }
  const telefone = normalizarTelefoneBrasileiro(value);
  if (!telefone) throw new OtpError("TELEFONE_INVALIDO");
  assertOtpAccess(telefone);
  await reserveOtpQuota(telefone, request);
  const [{ ordemEnvio }] = await prisma.$queryRaw<{ ordemEnvio: bigint }[]>`
    SELECT nextval(pg_get_serial_sequence('"DesafioOtp"', 'ordemEnvio')) AS "ordemEnvio"`;
  const { pinId } = await solicitarOtp(telefone);
  const criadoEm = new Date();
  const expiraEm = new Date(criadoEm.getTime() + OTP_VALIDITY_MS);
  const desafioId = randomBytes(32).toString("hex");
  await prisma.$transaction(async tx => {
    // Serializa publicações do mesmo telefone sem manter lock durante o envio.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${telefone}, 0))::text`;
    const newer = await tx.desafioOtp.findFirst({
      where: { telefone, ordemEnvio: { gt: ordemEnvio } }, select: { id: true },
    });
    if (newer) throw new AuthError("DESAFIO_INDISPONIVEL", 409, "Um código mais recente já foi solicitado.");
    await tx.desafioOtp.updateMany({
      where: { telefone, estado: { in: ["PENDENTE", "PROCESSANDO"] } },
      data: { estado: "INVALIDADO" },
    });
    await tx.desafioOtp.create({ data: { id: desafioId, nome: nome.trim(), telefone, pinId, criadoEm, expiraEm, ordemEnvio } });
  });
  return { enviado: true, desafioId };
}

export async function verificarDesafio(id: unknown, codigo: unknown, previousToken: string | null) {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) {
    throw new AuthError("DESAFIO_INVALIDO", 400, "Informe um desafio válido.");
  }
  if (typeof codigo !== "string" || !/^[0-9]{4}$/.test(codigo)) throw new OtpError("CODIGO_INVALIDO");
  const claimed = await prisma.desafioOtp.updateMany({
    where: { id, estado: "PENDENTE", expiraEm: { gt: new Date() }, tentativasIncorretas: { lt: MAX_WRONG_PINS } },
    data: { estado: "PROCESSANDO" },
  });
  if (claimed.count !== 1) {
    const existing = await prisma.desafioOtp.findUnique({ where: { id }, select: { expiraEm: true } });
    if (!existing) throw new AuthError("DESAFIO_INVALIDO", 404, "Desafio não encontrado.");
    if (existing.expiraEm <= new Date()) throw new AuthError("DESAFIO_EXPIRADO", 410, "Desafio expirado. Solicite um novo código.");
    throw new AuthError("DESAFIO_INDISPONIVEL", 409, "Desafio já utilizado ou indisponível para verificação.");
  }
  const desafio = await prisma.desafioOtp.findUniqueOrThrow({ where: { id } });
  try {
    await verificarOtp(desafio.pinId, codigo);
  } catch (error) {
    const wrongPin = error instanceof OtpError && error.code === "CODIGO_INCORRETO";
    const exhausted = wrongPin && desafio.tentativasIncorretas + 1 >= MAX_WRONG_PINS;
    const temporary = error instanceof OtpError && (error.code === "LIMITE_EXCEDIDO" ||
      (error.code === "PROVEDOR_INDISPONIVEL" && error.providerStatus !== undefined));
    await prisma.desafioOtp.updateMany({
      where: { id, estado: "PROCESSANDO" },
      data: {
        estado: (wrongPin && !exhausted) || temporary ? "PENDENTE" : "INVALIDADO",
        ...(wrongPin ? { tentativasIncorretas: { increment: 1 } } : {}),
      },
    });
    if (exhausted) throw new OtpError("TENTATIVAS_ESGOTADAS");
    throw error;
  }
  const token = newToken();
  const expiraEm = new Date(Date.now() + SESSION_SECONDS * 1000);
  await prisma.$transaction(async (tx) => {
    const consumed = await tx.desafioOtp.updateMany({
      where: { id, estado: "PROCESSANDO", expiraEm: { gt: new Date() } },
      data: { estado: "CONSUMIDO", consumidoEm: new Date() },
    });
    if (consumed.count !== 1) {
      const current = await tx.desafioOtp.findUnique({ where: { id }, select: { expiraEm: true } });
      if (current && current.expiraEm <= new Date()) throw new AuthError("DESAFIO_EXPIRADO", 410, "Desafio expirado. Solicite um novo código.");
      throw new AuthError("DESAFIO_INDISPONIVEL", 409, "Desafio indisponível. Solicite um novo código.");
    }
    const cliente = await tx.cliente.upsert({
      where: { telefone: desafio.telefone },
      create: { nome: desafio.nome, telefone: desafio.telefone, telefoneVerificado: true },
      update: { telefoneVerificado: true },
    });
    if (previousToken) await tx.sessao.deleteMany({ where: { tokenHash: tokenHash(previousToken) } });
    await tx.sessao.create({ data: { clienteId: cliente.id, tokenHash: tokenHash(token), expiraEm } });
  });
  return { token, expiraEm };
}
