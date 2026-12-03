"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Icon } from "@/components/ui/icon";
import { dateTime, methodLabel, money, operationLabel, paymentLabel, statusLabel, typeLabel } from "@/lib/order-presentation";
import { checkoutRequest, CheckoutRequestError } from "../checkout/payment-api";
import styles from "./admin.module.css";

export interface Order { id: string; criadoEm: string; tipo: string; formaPagamento: string | null; status: string; statusPagamento: string; totalCentavos: number; cliente: { nome: string } }
interface Detail extends Order {
  cliente: { nome: string; telefone: string }; subtotalCentavos: number; taxaEntregaCentavos: number;
  precisaTroco: boolean | null; trocoParaCentavos: number | null; pagamentoConfirmadoEm: string | null;
  entregaCep?: string; entregaRua?: string; entregaNumero?: string; entregaBairro?: string;
  entregaCidade?: string; entregaUf?: string; entregaComplemento?: string; entregaReferencia?: string;
  itens: { produtoId: string; nomeProduto: string; precoUnitarioCentavos: number; quantidade: number }[];
  alteracoes: { id: string; anterior: string; novo: string; criadoEm: string; admin: { login: string } }[];
  recebimentoDinheiro?: { criadoEm: string; valorCentavos: number; anterior: string; novo: string; admin: { login: string } };
  somenteLeitura?: boolean; podeReceber: boolean; podeCancelar: boolean; proximo: string | null;
}


interface Props {
  id: string;
  trigger: HTMLButtonElement;
  fallbackFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSessionExpired: (failure: CheckoutRequestError) => void;
  onUpdated: () => Promise<void>;
}

function OrderDetails({ order }: { order: Detail }) {
  return <>
    <section className={styles.detailSection}>
      <h3>Cliente</h3>
      <p>{order.cliente.nome} · {order.cliente.telefone}</p>
      {order.tipo === "ENTREGA" && <address>
        {order.entregaRua}, {order.entregaNumero} · {order.entregaBairro} · {order.entregaCidade}/{order.entregaUf} · {order.entregaCep}
        {order.entregaComplemento && <> · {order.entregaComplemento}</>}
        {order.entregaReferencia && <> · {order.entregaReferencia}</>}
      </address>}
    </section>
    <section className={styles.detailSection}>
      <h3>Itens do pedido</h3>
      <ul>{order.itens.map(item => <li className={styles.detailLine} key={item.produtoId}>
        <span>{item.quantidade} × {item.nomeProduto}</span><span>{money(item.precoUnitarioCentavos)} por unidade</span>
      </li>)}</ul>
      <dl className={styles.totals}>
        <div className={styles.detailLine}><dt>Subtotal</dt><dd>{money(order.subtotalCentavos)}</dd></div>
        <div className={styles.detailLine}><dt>Taxa de entrega</dt><dd>{money(order.taxaEntregaCentavos)}</dd></div>
        <div className={`${styles.detailLine} ${styles.total}`}><dt>Total</dt><dd>{money(order.totalCentavos)}</dd></div>
      </dl>
    </section>
    <section className={styles.detailSection}>
      <h3>Pagamento e andamento</h3>
      <dl className={styles.orderStatuses}>
        <div><dt>Forma de pagamento</dt><dd>{methodLabel(order.formaPagamento)}</dd></div>
        <div><dt>Status financeiro</dt><dd className={styles.statusPill}>{paymentLabel(order.statusPagamento)}</dd></div>
        <div><dt>Status operacional</dt><dd className={styles.statusPill}>{operationLabel(order)}</dd></div>
      </dl>
      {order.formaPagamento === "DINHEIRO" && <p>{order.precisaTroco && order.trocoParaCentavos !== null
        ? `Troco para ${money(order.trocoParaCentavos)} · Devolver ${money(order.trocoParaCentavos - order.totalCentavos)}` : "Sem troco"}</p>}
      {order.pagamentoConfirmadoEm && <p>Pagamento confirmado em {dateTime(order.pagamentoConfirmadoEm)}</p>}
    </section>
    <section className={styles.detailSection}>
      <h3>Histórico operacional</h3>
      {order.alteracoes.length === 0 ? <p>Sem alterações registradas.</p> : <ul>
        {order.alteracoes.map(event => <li key={event.id}>{dateTime(event.criadoEm)} · {event.admin.login} · {statusLabel(event.anterior)} → {statusLabel(event.novo)}</li>)}
      </ul>}
      {order.recebimentoDinheiro && <p>Recebimento de {money(order.recebimentoDinheiro.valorCentavos)} registrado por {order.recebimentoDinheiro.admin.login},
        em {dateTime(order.recebimentoDinheiro.criadoEm)} · {paymentLabel(order.recebimentoDinheiro.anterior)} → {paymentLabel(order.recebimentoDinheiro.novo)}</p>}
    </section>
  </>;
}

export function OrderModal({ id, trigger, fallbackFocus, onClose, onSessionExpired, onUpdated }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmBack = useRef<HTMLButtonElement>(null);
  const cashTrigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number>(undefined);
  const mutationInProgress = useRef(false);
  const startedOutside = useRef(false);

  const [closing, setClosing] = useState(false);
  const [order, setOrder] = useState<Detail>();
  const [availability, setAvailability] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const url = `/api/admin/pedido?id=${encodeURIComponent(id)}`;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const fallback = fallbackFocus.current;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const previousGutter = root.style.scrollbarGutter;
    if (innerWidth > root.clientWidth) root.style.scrollbarGutter = "stable";
    root.style.overflow = "hidden";
    dialog.showModal();
    headingRef.current?.focus();
    return () => {
      window.clearTimeout(closeTimer.current);
      dialog.close();
      root.style.overflow = previousOverflow;
      root.style.scrollbarGutter = previousGutter;
      (trigger.isConnected ? trigger : fallback)?.focus({ preventScroll: true });
    };
  }, [fallbackFocus, trigger]);

  useEffect(() => {
    const controller = new AbortController();
    void checkoutRequest<Detail>(url, undefined, undefined, "GET", { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      setOrder(value);
      setAvailability("ready");
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof CheckoutRequestError && failure.status === 401) onSessionExpired(failure);
      else {
        setAvailability("error");
        setError(failure instanceof Error ? failure.message : "Não foi possível carregar o pedido.");
      }
    });
    return () => controller.abort();
  }, [onSessionExpired, retry, url]);

  function dismiss() {
    if (mutationInProgress.current || closeTimer.current !== undefined) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(onClose, 150);
  }

  function keepFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]'));
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    if ((event.shiftKey && (active === first || active === headingRef.current)) ||
        (!event.shiftKey && active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  async function mutate(acao: "avancar" | "cancelar" | "receber") {
    if (!order || mutationInProgress.current || closeTimer.current !== undefined) return;
    mutationInProgress.current = true;
    headingRef.current?.focus({ preventScroll: true });
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await checkoutRequest("/api/admin/pedido", { id, acao, anterior: order.status, confirmado: acao === "receber" });
      setConfirm(false);
      setFeedback(acao === "receber" ? "Recebimento em dinheiro confirmado." : acao === "cancelar" ? "Pedido cancelado." : "Andamento do pedido atualizado.");
      const [detail, summary] = await Promise.allSettled([checkoutRequest<Detail>(url), onUpdated()]);
      if (detail.status === "fulfilled") setOrder(detail.value);
      else {
        setOrder(undefined);
        setAvailability("error");
        throw detail.reason;
      }
      if (summary.status === "rejected") throw summary.reason;
    } catch (failure) {
      if (failure instanceof CheckoutRequestError && failure.status === 401) onSessionExpired(failure);
      else setError(failure instanceof Error ? failure.message : "Não foi possível concluir a operação.");
    } finally {
      mutationInProgress.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialogRef} className={styles.orderModal} data-closing={closing || undefined}
    aria-labelledby="admin-order-title" onKeyDown={keepFocus}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onPointerDown={event => { startedOutside.current = event.target === event.currentTarget; }}
    onClick={event => {
      if (startedOutside.current && event.target === event.currentTarget) dismiss();
      startedOutside.current = false;
    }}>
    <div className={styles.modalFrame}>
      <header className={styles.modalHeader}>
        <div>
          <h2 id="admin-order-title" ref={headingRef} tabIndex={-1}>Detalhes do pedido</h2>
          <p className={styles.identifier}>{id}</p>
          {order && <p>{dateTime(order.criadoEm)} · {typeLabel(order.tipo)}</p>}
        </div>
        <button type="button" className={styles.closeIcon} disabled={busy} onClick={dismiss} aria-label="Fechar detalhes do pedido">
          <Icon name="close" />
        </button>
      </header>
      <div className={styles.modalContent} tabIndex={0} role="region" aria-label="Informações do pedido">
        {availability === "loading" && <p role="status">Carregando pedido…</p>}
        {order && <OrderDetails order={order} />}
        {availability === "error" && <button type="button" disabled={busy} onClick={() => {
          headingRef.current?.focus({ preventScroll: true });
          setError("");
          setAvailability("loading");
          setRetry(value => value + 1);
        }}>Tentar carregar novamente</button>}
      </div>
      <footer className={styles.modalFooter}>
        {order?.somenteLeitura && <p>Modo de recuperação. Pedido disponível somente para consulta.</p>}
        {error && <p role="alert" className={styles.modalError}>{error}</p>}
        {busy ? <p role="status">Atualizando pedido…</p> : feedback && <p role="status">{feedback}</p>}
        {order?.podeReceber && confirm && <p id="admin-cash-confirmation">
          Confirma que recebeu {money(order.totalCentavos)} em dinheiro?
        </p>}
        <div className={styles.modalActions}>
          {order?.podeReceber && confirm ? <>
            <button type="button" disabled={busy} aria-describedby="admin-cash-confirmation" onClick={() => void mutate("receber")}>Sim, recebi o valor</button>
            <button type="button" ref={confirmBack} disabled={busy} onClick={() => {
              setConfirm(false);
              window.requestAnimationFrame(() => cashTrigger.current?.focus());
            }}>Voltar</button>
          </> : <>
            {order?.proximo && <button type="button" disabled={busy} onClick={() => void mutate("avancar")}>{statusLabel(order.proximo)}</button>}
            {order?.podeCancelar && <button type="button" disabled={busy} onClick={() => {
              if (window.confirm("Cancelar este pedido em dinheiro ainda não pago?")) void mutate("cancelar");
            }}>Cancelar pedido</button>}
            {order?.podeReceber && <button type="button" ref={cashTrigger} disabled={busy} onClick={() => {
              setConfirm(true);
              window.requestAnimationFrame(() => confirmBack.current?.focus());
            }}>Confirmar recebimento</button>}
          </>}
          <button type="button" disabled={busy} onClick={dismiss}>Fechar</button>
        </div>
      </footer>
    </div>
  </dialog>;
}
