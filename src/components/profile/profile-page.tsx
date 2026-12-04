"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BottomNavigation } from "../layout/bottom-navigation";
import { CustomerIdentification } from "../checkout/customer-identification";
import { useCurrentCustomer } from "../checkout/use-current-customer";
import { checkoutRequest, CheckoutRequestError } from "../checkout/payment-api";
import { formatCellphone } from "../checkout/customer-api";
import { dateTime, methodLabel, money, operationLabel, paymentLabel, typeLabel } from "@/lib/order-presentation";
import styles from "../checkout/checkout-page.module.css";
import account from "./account.module.css";

interface Order {
  id: string; criadoEm: string; tipo: string; formaPagamento: string | null; status: string; statusPagamento: string;
  subtotalCentavos: number; taxaEntregaCentavos: number; totalCentavos: number;
  comprovante: boolean; retomarPix: boolean;
  itens: { produtoId: string; nomeProduto: string; quantidade: number; precoUnitarioCentavos: number }[];
}
interface History {
  cliente: { nome: string; telefone: string; telefoneVerificado: boolean };
  totalPedidos: number; pedidos: Order[]; proximoCursor: string | null;
}
function HistoryPanel({ onExpired }: { onExpired: () => void }) {
  const [data, setData] = useState<History>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const load = useCallback((cursor?: string, signal?: AbortSignal) => {
    void checkoutRequest<History>(`/api/perfil?limite=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      undefined, undefined, "GET", { signal }).then(next => {
      if (!signal?.aborted) setData(previous => cursor && previous ? { ...next, pedidos: [...previous.pedidos, ...next.pedidos] } : next);
    }, failure => {
      if (signal?.aborted) return;
      if (failure instanceof CheckoutRequestError && failure.status === 401) onExpired();
      else setError("Não foi possível consultar seu histórico agora.");
    }).finally(() => { if (!signal?.aborted) setBusy(false); });
  }, [onExpired]);
  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    return () => controller.abort();
  }, [load]);

  return <section aria-labelledby="history-heading" className={styles.panel} aria-busy={busy}>
    <h2 id="history-heading">Meus pedidos</h2>
    {data && <p>Pedidos registrados: {data.totalPedidos} (inclui pendentes e cancelados).</p>}
    {data?.pedidos.length === 0 && <p>Você ainda não fez pedidos.</p>}
    {data?.pedidos.map(order => <article key={order.id} className={account.record}>
      <h3>{dateTime(order.criadoEm)}</h3>
      <p className={account.break}>Pedido {order.id}</p>
      <p>{typeLabel(order.tipo)} · {methodLabel(order.formaPagamento)} · {money(order.totalCentavos)}</p>
      <p>{paymentLabel(order.statusPagamento)} · {operationLabel(order)}</p>
      <details>
        <summary>Ver detalhes</summary>
        <ul>{order.itens.map(item => <li key={item.produtoId}>{item.quantidade} × {item.nomeProduto} · {money(item.precoUnitarioCentavos)} por unidade</li>)}</ul>
        <dl className={styles.totals}>
          <div><dt>Subtotal</dt><dd>{money(order.subtotalCentavos)}</dd></div>
          <div><dt>Taxa de entrega</dt><dd>{money(order.taxaEntregaCentavos)}</dd></div>
          <div><dt>Total</dt><dd>{money(order.totalCentavos)}</dd></div>
        </dl>
      </details>
      <div className={account.actions}>
        {order.comprovante && <a className={styles.back} href={`/api/pedidos/${order.id}/comprovante`}>Baixar comprovante PDF</a>}
        {order.retomarPix && <Link className={styles.back} href={`/perfil/pedidos/${order.id}/pagamento`}>Retomar Pix</Link>}
      </div>
    </article>)}
    {error && <p role="alert">{error}</p>}
    {busy ? <p role="status">Carregando pedidos…</p> :
      (data?.proximoCursor || error) && <button type="button" className={styles.primary}
        onClick={() => { setBusy(true); setError(""); void load(data?.proximoCursor ?? undefined); }}>{error ? "Tentar novamente" : "Carregar mais pedidos"}</button>}
  </section>;
}

export function ProfilePage() {
  const session = useCurrentCustomer();
  const [expired, setExpired] = useState(false);
  const onExpired = useCallback(() => { setExpired(true); }, []);
  return <>
    <main className={`container ${styles.page} ${account.page}`}>
      <Link href="/" className={styles.back}>← Cardápio</Link>
      <h1>Perfil</h1>
      {session.status === "authenticated" && !expired ? <>
        <section className={styles.panel}>
          <h2>{session.customer.nome}</h2>
          <p>{formatCellphone(session.customer.telefone)} · Telefone verificado</p>
          <button className={styles.primary} disabled={session.loggingOut} type="button" onClick={() => void session.signOut()}>Sair da conta</button>
          {session.logoutError && <p role="alert">{session.logoutError}</p>}
        </section>
        <HistoryPanel key={session.customer.checkoutScope} onExpired={onExpired} />
      </> : <section className={styles.panel}>
        {expired ? <><p role="alert">Sua sessão expirou. Entre novamente para consultar os pedidos.</p>
          <button type="button" className={styles.primary} onClick={() => { setExpired(false); void session.refresh(); }}>Identificar-se novamente</button>
        </> : <CustomerIdentification session={session} />}
      </section>}
    </main>
    <BottomNavigation />
  </>;
}
