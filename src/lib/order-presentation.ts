export const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
export const dateTime = (value: string | Date) => new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Manaus",
}).format(new Date(value));

const operational: Record<string, string> = {
  PEDIDO_RECEBIDO: "Pedido recebido", EM_PREPARACAO: "Em preparo", PRONTO: "Pronto",
  PRONTO_PARA_RETIRADA: "Pronto para retirada", SAIU_PARA_ENTREGA: "Saiu para entrega",
  ENTREGUE: "Concluído (entrega)", RETIRADO: "Concluído (retirada)", CANCELADO: "Cancelado",
};
const financial: Record<string, string> = {
  PENDENTE: "Pendente", APROVADO: "Pago", RECUSADO: "Recusado", CANCELADO: "Cancelado",
  ESTORNADO: "Estornado", ESTORNADO_PARCIAL: "Estornado parcialmente", CONTESTADO: "Contestado",
};
export const methodLabel = (value: string | null) => ({ PIX: "Pix", DINHEIRO: "Dinheiro", CARTAO: "Cartão" }[value ?? ""] ?? "Não informado");
export const statusLabel = (value: string) => operational[value] ?? value;
export const paymentLabel = (value: string) => financial[value] ?? value;
export const typeLabel = (value: string) => value === "ENTREGA" ? "Entrega" : "Retirada";
export const operationLabel = (order: { status: string; formaPagamento: string | null; statusPagamento: string }) =>
  order.status !== "PEDIDO_RECEBIDO" ? statusLabel(order.status) :
    order.statusPagamento === "APROVADO" || (order.formaPagamento === "DINHEIRO" && order.statusPagamento === "PENDENTE")
      ? "Aguardando preparo" : order.statusPagamento === "PENDENTE" ? "Aguardando pagamento" : "Pedido recebido";
