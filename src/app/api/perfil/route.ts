import { prisma } from "../../../lib/prisma.ts";
import { pedidoFailure, pedidoJson } from "../../../server/pedidos/http.ts";
import { requireCliente } from "../../../server/pedidos/session.ts";
import { listarPedidos } from "../../../server/pedidos/service.ts";
import { parsePage } from "../../../server/pedidos/validation.ts";
import { receiptEligible } from "../../../server/pedidos/receipt-eligibility.ts";

export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    const id = await requireCliente(request);
    const { cursor, limite } = parsePage(request.url);
    const [client, history] = await Promise.all([
      prisma.cliente.findUniqueOrThrow({ where: { id }, select: { nome: true, telefone: true, telefoneVerificado: true, _count: { select: { pedidos: true } } } }),
      listarPedidos(id, limite, cursor),
    ]);
    const features = await prisma.pedido.findMany({ where: { clienteId: id, id: { in: history.pedidos.map(order => order.id) } }, select: {
      id: true, status: true, statusPagamento: true, formaPagamento: true, totalCentavos: true,
      recebimentoDinheiro: { select: { valorCentavos: true } },
      tentativasPagamento: { where: { encerrada: false }, take: 1, select: { id: true } },
    } });
    const byId = new Map(features.map(row => [row.id, row]));
    const { _count, ...cliente } = client;
    return pedidoJson({ cliente, totalPedidos: _count.pedidos, proximoCursor: history.proximoCursor,
      pedidos: history.pedidos.map(order => {
        const feature = byId.get(order.id);
        return { id: order.id, criadoEm: order.criadoEm, tipo: order.tipo, status: order.status,
          statusPagamento: order.statusPagamento, formaPagamento: order.formaPagamento, itens: order.itens,
          subtotalCentavos: order.subtotalCentavos, taxaEntregaCentavos: order.taxaEntregaCentavos, totalCentavos: order.totalCentavos,
          comprovante: Boolean(feature && receiptEligible(feature)),
          retomarPix: feature?.formaPagamento === "PIX" && feature.status === "PEDIDO_RECEBIDO" &&
            feature.statusPagamento === "PENDENTE" && feature.tentativasPagamento.length > 0 };
      }),
    });
  } catch (error) { return pedidoFailure(error); }
}
