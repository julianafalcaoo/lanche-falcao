export const contactWhatsAppUrl = "https://wa.me/5592994093977";

export function catalogWhatsAppUrl() {
  const message = "Olá! Vim pelo site do Lanche Falcão e gostaria de mais informações sobre o cardápio.";
  return `${contactWhatsAppUrl}?text=${encodeURIComponent(message)}`;
}

export function orderWhatsAppUrl(orderId: string) {
  const message = `Olá! Gostaria de obter informações sobre meu pedido nº ${orderId}, realizado pelo site do Lanche Falcão.`;
  return `${contactWhatsAppUrl}?text=${encodeURIComponent(message)}`;
}
