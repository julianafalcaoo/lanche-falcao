import { pedidoFailure } from "../../../../../server/pedidos/http.ts";
import { requireCliente } from "../../../../../server/pedidos/session.ts";
import { receiptForClient } from "../../../../../server/pedidos/receipt.ts";

export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const clienteId = await requireCliente(request);
    const { id } = await context.params;
    const bytes = await receiptForClient(clienteId, id);
    return new Response(new Uint8Array(bytes).buffer, { headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="comprovante-lanche-falcao-${id}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return pedidoFailure(error); }
}
