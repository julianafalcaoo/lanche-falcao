export interface CheckoutOrder {
  id: string;
  formaPagamento: "PIX" | "DINHEIRO" | "CARTAO";
  statusPagamento: "PENDENTE" | "APROVADO" | "RECUSADO" | "CANCELADO" | "ESTORNADO" | "ESTORNADO_PARCIAL" | "CONTESTADO";
  totalCentavos: number;
  subtotalCentavos?: number;
  taxaEntregaCentavos?: number;
  liberadoParaPreparo?: boolean;
}
export interface PaymentView {
  pedido: CheckoutOrder;
  serverTime?: string;
  tentativa: null | {
    id: string; statusExterno: string | null; detalheExterno: string | null; codigoErro: string | null;
    podeTentarNovamente: boolean; aguardando: boolean;
    pixExpiraEm?: string | null;
    podeSolicitarCancelamento?: boolean;
    qrCode: string | null; qrCodeBase64: string | null; ticketUrl: string | null;
  };
}
export interface CardData {
  token: string; payment_method_id: string; installments: number;
  payer: { email: string; identification?: { type: string; number: string } };
}
