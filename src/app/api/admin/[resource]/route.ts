import { areaOrigins, matchesRequestOrigin } from "../../../../lib/site-origins.ts";
import { protectMutation } from "../../../../server/auth/http.ts";
import { pedidoBody, pedidoFailure, pedidoJson } from "../../../../server/pedidos/http.ts";
import { adminLogin, adminLogout, requireAdmin } from "../../../../server/admin/session.ts";
import { adminClients, adminDashboard, adminOrderDetail, adminOrders, updateAdminOrder } from "../../../../server/admin/orders.ts";

export const runtime = "nodejs";
type Context = { params: Promise<{ resource: string }> };
const notFound = () => pedidoJson({ erro: "RECURSO_INEXISTENTE" }, 404);

export async function GET(request: Request, context: Context) {
  try {
    const origins = areaOrigins();
    if (origins && (!origins.admin || !matchesRequestOrigin(request.headers, origins.admin))) return notFound();
    await requireAdmin(request);
    const { resource } = await context.params;
    const params = new URL(request.url).searchParams;
    if (resource === "sessao") return pedidoJson({ autenticado: true });
    if (resource === "painel") return pedidoJson(await adminDashboard());
    if (resource === "clientes") return pedidoJson(await adminClients(params));
    if (resource === "pedidos") return pedidoJson(await adminOrders(params));
    if (resource === "pedido") {
      const order = await adminOrderDetail(params.get("id") ?? "");
      return pedidoJson(process.env.LF_ADMIN_RECOVERY_READ_ONLY === "true"
        ? { ...order, proximo: null, podeReceber: false, podeCancelar: false, somenteLeitura: true }
        : order);
    }
    return notFound();
  } catch (error) { return pedidoFailure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    protectMutation(request, "admin");
    const { resource } = await context.params;
    if (resource === "sessao") {
      const response = pedidoJson({ autenticado: true });
      response.headers.set("Set-Cookie", await adminLogin(request, await pedidoBody(request)));
      return response;
    }
    if (resource === "pedido") {
      const adminId = await requireAdmin(request);
      if (process.env.LF_ADMIN_RECOVERY_READ_ONLY === "true") {
        return pedidoJson({ erro: "ADMIN_SOMENTE_LEITURA", mensagem: "A administração está em modo de recuperação, somente para consulta." }, 503);
      }
      await updateAdminOrder(adminId, await pedidoBody(request));
      return pedidoJson({ atualizado: true });
    }
    return notFound();
  } catch (error) { return pedidoFailure(error); }
}

export async function DELETE(request: Request, context: Context) {
  try {
    protectMutation(request, "admin");
    if ((await context.params).resource !== "sessao") return notFound();
    const response = pedidoJson({ autenticado: false });
    response.headers.set("Set-Cookie", await adminLogout(request));
    return response;
  } catch (error) { return pedidoFailure(error); }
}
