import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { prisma } from "../../lib/prisma.ts";
import { PedidoError, isUuid } from "../pedidos/validation.ts";
import { paymentConfig, paymentCreationConfig } from "./config.ts";
import { mercadoPago, orderPayload, ProviderError } from "./client.ts";
import { applyOrderSnapshot, reconcileAttempt } from "./reconciliation.ts";
import { canPrepare, canRetryPayment, hasPaid } from "./states.ts";
import { parsePayment, record } from "./validation.ts";
import { sandboxPixInput } from "./sandbox.ts";

async function owned(clienteId: string, pedidoId: string) {
  if (!isUuid(pedidoId)) throw new PedidoError("PEDIDO_NAO_ENCONTRADO", 404, "Pedido não encontrado.");
  const pedido = await prisma.pedido.findFirst({ where: { id: pedidoId, clienteId } });
  if (!pedido) throw new PedidoError("PEDIDO_NAO_ENCONTRADO", 404, "Pedido não encontrado.");
  return pedido;
}
export async function paymentView(clienteId: string, pedidoId: string) {
  const pedido = await owned(clienteId, pedidoId);
  const attempt = await prisma.tentativaPagamento.findFirst({ where: { pedidoId }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }] });
  const serverTime = new Date();
  const showPix = pedido.formaPagamento === "PIX" && (!attempt?.pixExpiraEm || attempt.pixExpiraEm > serverTime);
  return { pedido: { id: pedido.id, formaPagamento: pedido.formaPagamento, statusPagamento: pedido.statusPagamento, totalCentavos: pedido.totalCentavos,
    subtotalCentavos: pedido.subtotalCentavos, taxaEntregaCentavos: pedido.taxaEntregaCentavos,
    liberadoParaPreparo: canPrepare(pedido.formaPagamento, pedido.statusPagamento) },
    serverTime,
    tentativa: attempt ? { id: attempt.id, statusExterno: attempt.statusExterno, detalheExterno: attempt.detalheExterno, codigoErro: attempt.codigoErro,
      podeTentarNovamente: canRetryPayment(attempt) && !hasPaid(pedido.statusPagamento),
      pixExpiraEm: attempt.pixExpiraEm,
      podeSolicitarCancelamento: pedido.formaPagamento === "PIX" && pedido.statusPagamento === "PENDENTE" &&
        !attempt.encerrada && Boolean(attempt.orderId) && ["created", "action_required"].includes(attempt.statusExterno ?? ""),
      aguardando: !attempt.encerrada, qrCode: showPix ? attempt.qrCode : null,
      qrCodeBase64: showPix ? attempt.qrCodeBase64 : null, ticketUrl: showPix ? attempt.ticketUrl : null } : null };
}

export async function cancelPix(clienteId: string, pedidoId: string) {
  const pedido = await owned(clienteId, pedidoId);
  if (pedido.formaPagamento !== "PIX") return paymentView(clienteId, pedidoId);
  const attempt = await prisma.tentativaPagamento.findFirst({ where: { pedidoId, encerrada: false } });
  if (attempt?.orderId) {
    try { await reconcileAttempt(attempt.id, 0, "cancel"); } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
    }
  }
  return paymentView(clienteId, pedidoId);
}

export async function processPayment(clienteId: string, pedidoId: string, body?: unknown, clientKey?: string) {
  const pedido = await owned(clienteId, pedidoId);
  if (pedido.formaPagamento === "DINHEIRO") return paymentView(clienteId, pedidoId);
  if (!pedido.formaPagamento) throw new PedidoError("PAGAMENTO_INVALIDO", 422, "Este pedido não possui forma de pagamento.");
  if (body === undefined) {
    const latest = await prisma.tentativaPagamento.findFirst({ where: { pedidoId }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }] });
    if (latest?.orderId) {
      try { await reconcileAttempt(latest.id, 60000); } catch (error) { if (!(error instanceof ProviderError)) throw error; }
      return paymentView(clienteId, pedidoId);
    }
  }
  if (hasPaid(pedido.statusPagamento)) return paymentView(clienteId, pedidoId);
  if (pedido.formaPagamento === "CARTAO" && body !== undefined) {
    throw new PedidoError("CARTAO_INDISPONIVEL", 503, "Cartão temporariamente indisponível.");
  }
  if (body === undefined) paymentConfig();
  else paymentCreationConfig();
  const automaticPix = pedido.formaPagamento === "PIX" && record(body) && Object.keys(body).length === 1 && body.iniciarPix === true;
  const input = body === undefined ? null : parsePayment(automaticPix ? sandboxPixInput() : body, pedido.formaPagamento);
  const payload = input ? orderPayload(pedido, input) : null;
  const hash = payload ? createHash("sha256").update(JSON.stringify(payload)).digest("hex") : null;
  // Um retry de antes da configuração do vencimento precisa repetir o corpo original.
  const previousPayload = input && pedido.formaPagamento === "PIX" ? orderPayload(pedido, input, false) : null;
  const previousHash = previousPayload ? createHash("sha256").update(JSON.stringify(previousPayload)).digest("hex") : null;
  const lease = new Date(Date.now() + 60000);
  const attempt = await prisma.$transaction(async tx => {
    // Serializa reserva local, sem manter transação aberta durante a chamada externa.
    await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id = ${pedidoId}::uuid FOR UPDATE`;
    const current = await tx.pedido.findUniqueOrThrow({ where: { id: pedidoId } });
    if (current.formaPagamento !== pedido.formaPagamento) {
      throw new PedidoError("FORMA_PAGAMENTO_ALTERADA", 409, "A forma de pagamento mudou. Consulte o pedido antes de continuar.");
    }
    if (hasPaid(current.statusPagamento) || current.status !== "PEDIDO_RECEBIDO") return null;
    let selected = clientKey ? await tx.tentativaPagamento.findUnique({ where: { pedidoId_chaveCliente: { pedidoId, chaveCliente: clientKey } } }) : null;
    if (selected && hash && ![hash, previousHash].includes(selected.requisicaoHash)) throw new PedidoError("IDEMPOTENCIA_CONFLITO", 409, "Esta tentativa já foi usada com outros dados. Consulte a situação do pagamento.");
    if (!selected) {
      const active = await tx.tentativaPagamento.findFirst({ where: { pedidoId, encerrada: false } });
      if (active) selected = active;
      else if (payload && hash && clientKey) {
        if (!["PENDENTE", "RECUSADO", "CANCELADO"].includes(current.statusPagamento)) return null;
        const history = await tx.tentativaPagamento.findMany({ where: { pedidoId }, select: { encerrada: true, statusLocal: true } });
        if (history.some(row => !canRetryPayment(row))) return null;
        const method = payload.transactions.payments[0].payment_method;
        selected = await tx.tentativaPagamento.create({ data: { pedidoId, chaveCliente: clientKey, chaveProvedor: randomUUID(), requisicaoHash: hash, statusLocal: "PENDENTE", metodoExterno: method.id, tipoMetodoExterno: method.type } });
        await tx.pedido.update({ where: { id: pedidoId }, data: { statusPagamento: "PENDENTE" } });
      } else selected = await tx.tentativaPagamento.findFirst({ where: { pedidoId }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }] });
    }
    if (!selected || selected.encerrada || (selected.bloqueadaAte && selected.bloqueadaAte > new Date())) return null;
    if (!payload && Date.now() - (selected.reconciliadaEm ?? selected.criadoEm).getTime() < 60000) return null;
    // Sem ID remoto, só repetir o MESMO payload/chave. Token não é persistido.
    if (!selected.orderId && payload && (![hash, previousHash].includes(selected.requisicaoHash) || selected.chaveCliente !== clientKey || Date.now() - selected.criadoEm.getTime() > 86400000 || selected.codigoErro === "RECONCILIACAO_NECESSARIA")) return null;
    return tx.tentativaPagamento.update({ where: { id: selected.id }, data: {
      bloqueadaAte: lease, ...(payload && !selected.orderId ? { envios: { increment: 1 } } : { reconciliadaEm: new Date() }),
    } });
  });
  if (!attempt) return paymentView(clienteId, pedidoId);
  try {
    let raw: unknown;
    if (attempt.orderId) raw = await mercadoPago.get(attempt.orderId);
    else if (payload) raw = await mercadoPago.create(previousPayload && attempt.requisicaoHash === previousHash ? previousPayload : payload, attempt.chaveProvedor);
    else {
      // Recuperação de resposta perdida sem guardar token de cartão no banco/browser.
      const search = await mercadoPago.search(pedidoId, attempt.criadoEm);
      const known = await prisma.tentativaPagamento.findMany({ where: { pedidoId, orderId: { not: null } }, select: { orderId: true } });
      if (!record(search) || !Array.isArray(search.data) || search.data.length >= 20) throw new ProviderError("RECONCILIACAO_NECESSARIA");
      const candidates = search.data.filter(item => record(item) && item.external_reference === pedidoId && typeof item.id === "string" && /^ORD[a-zA-Z0-9]{10,60}$/.test(item.id) && !known.some(previous => previous.orderId === item.id));
      if (candidates.length !== 1) throw new ProviderError("RECONCILIACAO_NECESSARIA");
      raw = await mercadoPago.get(candidates[0].id);
    }
    await applyOrderSnapshot(attempt.id, lease, raw);
  } catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("RESPOSTA_INCERTA");
    // Erro de consulta nunca autoriza uma nova cobrança; a Order já existe.
    const definitive = failure.definitive && !attempt.orderId && payload !== null && attempt.envios === 1;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id = ${pedidoId}::uuid FOR UPDATE`;
      const changed = await tx.tentativaPagamento.updateMany({ where: { id: attempt.id, bloqueadaAte: lease }, data: { codigoErro: failure.code, encerrada: definitive, ...(definitive ? { statusLocal: "RECUSADO" } : {}), bloqueadaAte: new Date(Date.now() + failure.waitSeconds * 1000) } });
      const current = await tx.pedido.findUniqueOrThrow({ where: { id: pedidoId } });
      if (changed.count && definitive && !hasPaid(current.statusPagamento)) await tx.pedido.update({ where: { id: pedidoId }, data: { statusPagamento: "RECUSADO" } });
    });
  }
  return paymentView(clienteId, pedidoId);
}
