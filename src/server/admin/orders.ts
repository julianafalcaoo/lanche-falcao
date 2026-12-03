import "server-only";
import { prisma } from "../../lib/prisma.ts";
import type { Prisma, StatusPedido } from "../../generated/prisma/client.ts";
import { PedidoError, isUuid } from "../pedidos/validation.ts";
import { orderSelect } from "../pedidos/service.ts";
import { canPrepare } from "../mercado-pago/states.ts";

type OperationOrder = { status: StatusPedido; tipo: string; formaPagamento: string | null; statusPagamento: string };
export function nextOperation(order: OperationOrder): StatusPedido | null {
  const paid = order.statusPagamento === "APROVADO";
  const readyForPreparation = canPrepare(order.formaPagamento, order.statusPagamento);
  const delivery = order.tipo === "ENTREGA";
  switch (order.status) {
    case "PEDIDO_RECEBIDO": return readyForPreparation ? "EM_PREPARACAO" : null;
    case "EM_PREPARACAO": return readyForPreparation ? delivery ? "PRONTO" : "PRONTO_PARA_RETIRADA" : null;
    case "PRONTO": return delivery ? readyForPreparation ? "SAIU_PARA_ENTREGA" : null : paid ? "RETIRADO" : null;
    case "PRONTO_PARA_RETIRADA": return !delivery && paid ? "RETIRADO" : null;
    case "SAIU_PARA_ENTREGA": return delivery && paid ? "ENTREGUE" : null;
    default: return null;
  }
}

export function cashEligible(order: OperationOrder) {
  return order.formaPagamento === "DINHEIRO" && order.statusPagamento === "PENDENTE" &&
    (order.tipo === "ENTREGA" ? order.status === "SAIU_PARA_ENTREGA" : ["PRONTO", "PRONTO_PARA_RETIRADA"].includes(order.status));
}

const notFound = () => new PedidoError("PEDIDO_NAO_ENCONTRADO", 404, "Pedido não encontrado.");
const conflict = () => new PedidoError("PEDIDO_TRANSICAO_INVALIDA", 409, "A operação não é permitida no estado atual do pedido.");
const cancellationEligible = (order: OperationOrder) => order.status === "PEDIDO_RECEBIDO" &&
  order.formaPagamento === "DINHEIRO" && order.statusPagamento === "PENDENTE";

export async function updateAdminOrder(adminId: string, input: unknown) {
  if (!input || typeof input !== "object" || !("id" in input) || !isUuid(input.id) || !("acao" in input)) throw notFound();
  const { id, acao } = input;
  return prisma.$transaction(async tx => {
    // Mesma trava usada pelo processamento financeiro.
    await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.pedido.findUnique({ where: { id }, include: { recebimentoDinheiro: true } });
    if (!order) throw notFound();
    if (acao === "receber") {
      if (!("confirmado" in input) || input.confirmado !== true) throw conflict();
      if (order.formaPagamento === "DINHEIRO" && order.statusPagamento === "APROVADO" && order.recebimentoDinheiro) return;
      if (!cashEligible(order)) throw conflict();
      const now = new Date();
      await tx.recebimentoDinheiro.create({ data: {
        pedidoId: id, adminId, valorCentavos: order.totalCentavos, anterior: "PENDENTE", novo: "APROVADO", criadoEm: now,
      } });
      await tx.pedido.update({ where: { id }, data: { statusPagamento: "APROVADO", pagamentoConfirmadoEm: now } });
      return;
    }
    if (!("anterior" in input) || input.anterior !== order.status) throw conflict();
    const cancel = acao === "cancelar" && cancellationEligible(order);
    const next = cancel ? "CANCELADO" : acao === "avancar" ? nextOperation(order) : null;
    if (!next || (["ENTREGUE", "RETIRADO"].includes(next) && order.formaPagamento === "DINHEIRO" && !order.recebimentoDinheiro)) throw conflict();
    if (cancel && await tx.tentativaPagamento.findFirst({ where: { pedidoId: id, encerrada: false }, select: { id: true } })) throw conflict();
    await tx.pedido.update({ where: { id }, data: { status: next, ...(cancel ? { statusPagamento: "CANCELADO" } : {}) } });
    await tx.alteracaoPedido.create({ data: { pedidoId: id, adminId, anterior: order.status, novo: next } });
  });
}

const summary = {
  id: true, criadoEm: true, totalCentavos: true, tipo: true, formaPagamento: true, status: true, statusPagamento: true,
  cliente: { select: { nome: true } },
} satisfies Prisma.PedidoSelect;
const paid: Prisma.PedidoWhereInput = {
  statusPagamento: "APROVADO", OR: [{ formaPagamento: "PIX" }, { formaPagamento: "CARTAO" }, { recebimentoDinheiro: { isNot: null } }],
};
const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Manaus", year: "numeric", month: "2-digit", day: "2-digit" });
function dayRange(day: string) {
  const start = new Date(`${day}T00:00:00-04:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(start.getTime()) || localDay.format(start) !== day) {
    throw new PedidoError("DATA_INVALIDA", 400, "Informe uma data válida.");
  }
  return { gte: start, lt: new Date(start.getTime() + 86400000) };
}

export async function adminDashboard() {
  const today = dayRange(localDay.format(new Date()));
  const [pedidosHoje, aguardandoPreparo, emPreparo, concluidos, clientes, sales, daily] = await prisma.$transaction([
    prisma.pedido.count({ where: { criadoEm: today } }),
    prisma.pedido.count({ where: { status: "PEDIDO_RECEBIDO", OR: [paid, { formaPagamento: "DINHEIRO", statusPagamento: "PENDENTE" }] } }),
    prisma.pedido.count({ where: { status: "EM_PREPARACAO" } }),
    prisma.pedido.count({ where: { status: { in: ["ENTREGUE", "RETIRADO"] } } }),
    prisma.cliente.count(),
    prisma.pedido.aggregate({ where: paid, _sum: { totalCentavos: true } }),
    prisma.pedido.aggregate({ where: { ...paid, pagamentoConfirmadoEm: today }, _sum: { totalCentavos: true } }),
  ]);
  return { pedidosHoje, aguardandoPreparo, emPreparo, concluidos, clientes, vendasPagas: sales._sum.totalCentavos ?? 0, vendasHoje: daily._sum.totalCentavos ?? 0 };
}

const pageSize = 20;
function pageOptions(params: URLSearchParams) {
  const page = Number(params.get("pagina") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 500) throw new PedidoError("PAGINA_INVALIDA", 400, "Página inválida.");
  return { skip: (page - 1) * pageSize, take: pageSize + 1 };
}

export async function adminClients(params: URLSearchParams) {
  const search = params.get("busca")?.trim().slice(0, 100);
  const digits = search?.replace(/\D/g, "");
  const rows = await prisma.cliente.findMany({
    where: search ? { OR: [{ nome: { contains: search, mode: "insensitive" } }, ...(digits ? [{ telefone: { contains: digits } }] : [])] } : {},
    select: { id: true, nome: true, telefone: true, telefoneVerificado: true, criadoEm: true, _count: { select: { pedidos: true } } },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }], ...pageOptions(params),
  });
  return { rows: rows.slice(0, pageSize), more: rows.length > pageSize };
}

export const adminFilters = {
  tipo: ["ENTREGA", "RETIRADA"],
  formaPagamento: ["PIX", "DINHEIRO", "CARTAO"],
  statusPagamento: ["PENDENTE", "APROVADO", "RECUSADO", "CANCELADO", "ESTORNADO", "ESTORNADO_PARCIAL", "CONTESTADO"],
  status: ["PEDIDO_RECEBIDO", "EM_PREPARACAO", "PRONTO", "SAIU_PARA_ENTREGA", "ENTREGUE", "PRONTO_PARA_RETIRADA", "RETIRADO", "CANCELADO"],
} as const;
export async function adminOrders(params: URLSearchParams) {
  const where: Prisma.PedidoWhereInput = {};
  for (const [key, allowed] of Object.entries(adminFilters)) {
    const value = params.get(key);
    if (!value) continue;
    if (!allowed.some(item => item === value)) throw new PedidoError("FILTRO_INVALIDO", 400, "Filtro de pedido inválido.");
    Object.assign(where, { [key]: value });
  }
  const date = params.get("data");
  if (date) where.criadoEm = dayRange(date);
  const clienteId = params.get("cliente");
  if (clienteId) {
    if (!isUuid(clienteId)) throw new PedidoError("FILTRO_INVALIDO", 400, "Cliente inválido.");
    where.clienteId = clienteId;
  }
  const rows = await prisma.pedido.findMany({
    where, select: summary, orderBy: [{ criadoEm: "desc" }, { id: "desc" }], ...pageOptions(params),
  });
  return { rows: rows.slice(0, pageSize), more: rows.length > pageSize };
}

export async function adminOrderDetail(id: string) {
  if (!isUuid(id)) throw notFound();
  const order = await prisma.pedido.findUnique({ where: { id }, select: {
    ...orderSelect, pagamentoConfirmadoEm: true,
    cliente: { select: { nome: true, telefone: true } },
    alteracoes: { orderBy: { criadoEm: "asc" }, select: { id: true, anterior: true, novo: true, criadoEm: true, admin: { select: { login: true } } } },
    recebimentoDinheiro: { select: { valorCentavos: true, anterior: true, novo: true, criadoEm: true, admin: { select: { login: true } } } },
  } });
  if (!order) throw notFound();
  const next = nextOperation(order);
  return { ...order, podeReceber: cashEligible(order), podeCancelar: cancellationEligible(order),
    proximo: order.formaPagamento === "DINHEIRO" && !order.recebimentoDinheiro && (next === "ENTREGUE" || next === "RETIRADO") ? null : next };
}
