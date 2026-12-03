"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { checkoutRequest, CheckoutRequestError } from "../checkout/payment-api";
import { PaymentStage } from "../checkout/payment-stage";
import type { CheckoutOrder, PaymentView } from "@/types/checkout-payment";
import styles from "../checkout/checkout-page.module.css";

export function RecoverPayment({ id }: { id: string }) {
  const router = useRouter();
  const [order, setOrder] = useState<CheckoutOrder>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void checkoutRequest<PaymentView>(`/api/pedidos/${encodeURIComponent(id)}/pagamento`, undefined, undefined, "GET", { signal: controller.signal })
      .then(({ pedido, tentativa }) => {
        if (pedido.formaPagamento !== "PIX" || !tentativa) throw new Error("Este pedido não tem Pix para retomar.");
        if (!controller.signal.aborted) setOrder(pedido);
      }).catch(failure => {
        if (!controller.signal.aborted) setError(failure instanceof CheckoutRequestError && failure.status === 401
          ? "Identifique-se no perfil para retomar este pedido." : "Não foi possível retomar o Pix desse pedido.");
      });
    return () => controller.abort();
  }, [id]);
  return <main className={`container ${styles.page}`}>
    <Link className={styles.back} href="/perfil">← Meus pedidos</Link>
    <h1>Pagamento do pedido</h1>
    {order ? <PaymentStage key={`${order.id}:${order.formaPagamento}`} order={order} cardAvailable={false} recoverOnly
      onMethodChanged={setOrder} onFinish={() => router.push("/perfil")} />
      : error ? <p role="alert">{error}</p> : <p role="status">Consultando pedido…</p>}
  </main>;
}
