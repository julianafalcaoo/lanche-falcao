import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { prisma } from "../../lib/prisma.ts";
import { dateTime, methodLabel, money, typeLabel } from "../../lib/order-presentation.ts";
import { PedidoError, isUuid } from "./validation.ts";
import { orderSelect } from "./service.ts";
import { receiptEligible } from "./receipt-eligibility.ts";

interface ReceiptData {
  id: string; tipo: string; formaPagamento: string | null; criadoEm: Date;
  pagamentoConfirmadoEm: Date | null; cliente: { nome: string; telefone: string };
  subtotalCentavos: number; taxaEntregaCentavos: number; totalCentavos: number;
  itens: { nomeProduto: string; quantidade: number; precoUnitarioCentavos: number; subtotalCentavos: number }[];
}
export async function createReceipt(order: ReceiptData) {
  const document = await PDFDocument.create();
  document.setTitle("Comprovante de pagamento — Lanche Falcão");
  document.setAuthor("Lanche Falcão");
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(regular.getCharacterSet());
  const safe = (value: string) => [...value.replace(/\s+/g, " ")].map(character => charset.has(character.codePointAt(0)!) ? character : "?").join("");
  const purple = rgb(0.27, 0.13, 0.41);
  let page = document.addPage([595, 842]);
  let y = 0;
  function heading() {
    page.drawRectangle({ x: 0, y: 760, width: 595, height: 82, color: purple });
    page.drawText("Lanche Falcão", { x: 42, y: 799, size: 21, font: bold, color: rgb(1, 1, 1) });
    page.drawText("Comprovante de pagamento", { x: 42, y: 777, size: 13, font: regular, color: rgb(1, 1, 1) });
    page.drawText("Documento sem valor fiscal", { x: 42, y: 34, size: 10, font: regular });
    y = 731;
  }
  function line(value: string, font: PDFFont = regular) {
    const size = 11;
    let buffer = "";
    function print() {
      if (y < 60) { page = document.addPage([595, 842]); heading(); }
      page.drawText(buffer.trimEnd(), { x: 42, y, size, font });
      y -= 17;
    }
    for (const char of safe(value)) {
      if (buffer && font.widthOfTextAtSize(buffer + char, size) > 510) { print(); buffer = ""; }
      buffer += char;
    }
    print();
  }
  heading();
  line(`Pedido ${order.id}`, bold);
  line(`Cliente: ${order.cliente.nome}`);
  line(`Telefone: final ${order.cliente.telefone.slice(-4)}`);
  line(`Data do pedido: ${dateTime(order.criadoEm)} (Manaus)`);
  if (order.pagamentoConfirmadoEm) line(`Confirmação: ${dateTime(order.pagamentoConfirmadoEm)} (Manaus)`);
  line(`${typeLabel(order.tipo)} • ${methodLabel(order.formaPagamento)} • Pago`);
  y -= 12;
  line("Produtos", bold);
  for (const item of order.itens) {
    line(`${item.quantidade} × ${item.nomeProduto} | ${money(item.precoUnitarioCentavos)} un. | ${money(item.subtotalCentavos)}`);
  }
  y -= 12;
  line(`Subtotal: ${money(order.subtotalCentavos)}`);
  line(`Taxa de entrega: ${money(order.taxaEntregaCentavos)}`);
  line(`Total pago: ${money(order.totalCentavos)}`, bold);
  return document.save();
}

export async function receiptForClient(clienteId: string, id: string) {
  if (!isUuid(id)) throw new PedidoError("PEDIDO_NAO_ENCONTRADO", 404, "Pedido não encontrado.");
  const order = await prisma.pedido.findFirst({ where: { id, clienteId }, select: {
    ...orderSelect, pagamentoConfirmadoEm: true, cliente: { select: { nome: true, telefone: true } },
    recebimentoDinheiro: { select: { valorCentavos: true } },
  } });
  if (!order) throw new PedidoError("PEDIDO_NAO_ENCONTRADO", 404, "Pedido não encontrado.");
  if (!receiptEligible(order)) throw new PedidoError("COMPROVANTE_INDISPONIVEL", 409, "O pagamento não está elegível para comprovante.");
  return createReceipt(order);
}
