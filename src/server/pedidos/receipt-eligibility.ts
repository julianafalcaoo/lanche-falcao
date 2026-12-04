export function receiptEligible(order: {
  status: string; statusPagamento: string; formaPagamento: string | null; totalCentavos: number;
  recebimentoDinheiro: { valorCentavos: number } | null;
}) {
  return order.status !== "CANCELADO" && order.statusPagamento === "APROVADO" &&
    (order.formaPagamento === "PIX" || (order.formaPagamento === "DINHEIRO" &&
      order.recebimentoDinheiro?.valorCentavos === order.totalCentavos));
}
