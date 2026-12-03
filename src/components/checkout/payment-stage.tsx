"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardData, CheckoutOrder, PaymentView } from "@/types/checkout-payment";
import { emptyPayment, paymentError, reaisToCentavos } from "@/lib/payment";
import { orderWhatsAppUrl } from "@/lib/whatsapp";
import { CardPayment } from "./card-payment";
import { PaymentOptions } from "./payment-options";
import { OrderTotals } from "./order-summary";
import { checkoutRequest, CheckoutRequestError, validOrder } from "./payment-api";
import { usePaymentPolling } from "./use-payment-polling";
import styles from "./checkout-page.module.css";

export function PaymentStage({ order, cardAvailable, onMethodChanged, onFinish, recoverOnly = false }: {
  order: CheckoutOrder; cardAvailable: boolean; onMethodChanged: (order: CheckoutOrder) => void; onFinish: () => void;
  recoverOnly?: boolean;
}) {
  const [view, setView] = useState<PaymentView | null>(null);
  const [clock, setClock] = useState<{ deadline: number; at: number } | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pixEnvironment, setPixEnvironment] = useState<"test" | "production" | null>(null);
  const [email, setEmail] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState(emptyPayment);
  const lock = useRef(false);
  const loadingView = useRef(true);
  const [lastPayload, setLastPayload] = useState<object | null>(null);
  const clientKey = useRef<string | null>(null);
  const api = `/api/pedidos/${order.id}/pagamento`;
  const updateView = useCallback((data: PaymentView) => {
    setView(data);
    const duration = Date.parse(data.tentativa?.pixExpiraEm ?? "") - Date.parse(data.serverTime ?? "");
    const at = performance.now();
    setClock(Number.isFinite(duration) ? { deadline: at + duration, at } : null);
    setElapsedSeconds(0);
  }, []);
  const pay = useCallback(async (body?: object) => {
    if (lock.current || loadingView.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if (body) {
        const keyName = `lanche-falcao:payment-key:${order.id}`;
        clientKey.current ??= sessionStorage.getItem(keyName) ?? crypto.randomUUID();
        sessionStorage.setItem(keyName, clientKey.current);
        setLastPayload(body);
      }
      const data = await checkoutRequest<PaymentView>(api, body ?? { consultar: true }, body ? clientKey.current! : undefined);
      if (data.pedido.formaPagamento !== order.formaPagamento) {
        onMethodChanged(data.pedido);
        return true;
      }
      updateView(data);
      if (data.tentativa && (!data.tentativa.codigoErro || data.tentativa.podeTentarNovamente)) setLastPayload(null);
      if (data.tentativa?.codigoErro) setError(data.tentativa.podeTentarNovamente ? "O pagamento não foi iniciado. Tente novamente em instantes." : "Não foi possível confirmar o pagamento. Verifique novamente ou repita esta tentativa.");
      return true;
    } catch (failure) {
      if (failure instanceof CheckoutRequestError && failure.status === 422) {
        setLastPayload(null);
        sessionStorage.removeItem(`lanche-falcao:payment-key:${order.id}`);
        clientKey.current = null;
      }
      setError(failure instanceof Error && failure.name !== "TimeoutError" ? failure.message : "A resposta demorou. Verifique o pagamento antes de tentar novamente.");
      return false;
    }
    finally { lock.current = false; setBusy(false); }
  }, [api, order.formaPagamento, order.id, onMethodChanged, updateView]);
  useEffect(() => {
    let active = true;
    loadingView.current = true;
    void checkoutRequest<PaymentView>(api).then(async data => {
      if (!active) return;
      loadingView.current = false;
      updateView(data);
      if (data.pedido.formaPagamento === "PIX") {
        const config = await checkoutRequest<{ ambiente: "test" | "production" }>("/api/pagamentos/config");
        if (!active) return;
        if (config.ambiente !== "test" && config.ambiente !== "production") throw new Error("Ambiente inválido");
        setPixEnvironment(config.ambiente);
        if (!recoverOnly && config.ambiente === "test" && data.pedido.statusPagamento !== "APROVADO" && !data.tentativa) void pay({ iniciarPix: true });
      }
    }).catch(() => {
      if (active) {
        loadingView.current = false;
        setError("Não foi possível consultar o pagamento. Tente verificar novamente.");
      }
    });
    return () => { active = false; };
  }, [api, pay, recoverOnly, updateView]);
  async function cardSubmit(data: CardData, paymentType: string) {
    // Lista explícita: nunca encaminha formData integral nem total informado pelo SDK.
    await pay({
      payer: { email: data.payer.email, ...(data.payer.identification ? { identification: { type: data.payer.identification.type, number: data.payer.identification.number } } : {}) },
      card: { token: data.token, payment_method_id: data.payment_method_id, installments: data.installments, payment_type_id: paymentType }
    });
  }
  function newAttempt() {
    sessionStorage.removeItem(`lanche-falcao:payment-key:${order.id}`);
    clientKey.current = null; setLastPayload(null); setView(current => current ? { ...current, tentativa: null } : null); setError("");
    setClock(null);
    if (order.formaPagamento === "PIX" && pixEnvironment === "test") void pay({ iniciarPix: true });
  }
  const current = view?.pedido ?? order;
  const polling = current.formaPagamento === "PIX" && current.statusPagamento === "PENDENTE" &&
    (!view || Boolean(view.tentativa?.aguardando || lastPayload));
  const lastRecovery = useRef(-Infinity);
  const check = useCallback(async (signal: AbortSignal) => {
    if (lock.current || loadingView.current) return true;
    lock.current = true;
    try {
      let data = await checkoutRequest<PaymentView>(api, undefined, undefined, "GET", { signal });
      if (data.tentativa?.aguardando && performance.now() - lastRecovery.current >= 60000) {
        lastRecovery.current = performance.now();
        data = await checkoutRequest<PaymentView>(api, { consultar: true }, undefined, "POST", { signal });
      }
      if (!signal.aborted) {
        if (data.pedido.formaPagamento !== order.formaPagamento) onMethodChanged(data.pedido);
        else updateView(data);
      }
      return data.pedido.statusPagamento === "PENDENTE" && Boolean(data.tentativa?.aguardando);
    } finally { lock.current = false; }
  }, [api, onMethodChanged, order.formaPagamento, updateView]);
  const { failure, refresh } = usePaymentPolling(polling, check);
  const remaining = clock ? Math.max(0, Math.ceil((clock.deadline - clock.at) / 1000) - elapsedSeconds) : null;
  const expired = remaining === 0;
  const attemptId = view?.tentativa?.id;
  const finalAttempt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!clock || !polling) return;
    const timer = setInterval(() => setElapsedSeconds(Math.floor((performance.now() - clock.at) / 1000)), 250);
    return () => clearInterval(timer);
  }, [clock, polling]);
  useEffect(() => {
    if (!polling || !expired || !attemptId || finalAttempt.current === attemptId) return;
    finalAttempt.current = attemptId;
    lastRecovery.current = -Infinity;
    refresh();
  }, [attemptId, expired, polling, refresh]);
  const cash = current.formaPagamento === "DINHEIRO";
  const approved = current.statusPagamento === "APROVADO";
  const cardBlocked = current.formaPagamento === "CARTAO" && !cardAvailable;
  const afterPaymentMessage = { ESTORNADO: "Pagamento estornado integralmente.", ESTORNADO_PARCIAL: "Pagamento estornado parcialmente.", CONTESTADO: "Pagamento em contestação. Entre em contato com a lanchonete." }[current.statusPagamento as "ESTORNADO" | "ESTORNADO_PARCIAL" | "CONTESTADO"];
  const canStart = view && !view.tentativa && !cash && !approved && !lastPayload;
  const canChange = ["PENDENTE", "RECUSADO", "CANCELADO"].includes(current.statusPagamento);
  const blocked = !view || (view.tentativa && !view.tentativa.podeTentarNovamente) || Boolean(lastPayload);
  async function cancelCurrentPix() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const data = await checkoutRequest<PaymentView>(api, { cancelarPix: true });
      updateView(data);
      if (data.tentativa?.aguardando) setError("O cancelamento ainda não foi confirmado. Continue acompanhando este pedido.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível consultar o cancelamento.");
    } finally { lock.current = false; setBusy(false); }
  }
  async function changeMethod() {
    if (lock.current || blocked) return;
    const validation = paymentError(selection, current.totalCentavos);
    if (validation) { setError(validation); return; }
    lock.current = true; setBusy(true); setError("");
    try {
      const payment = selection.formaPagamento === "DINHEIRO"
        ? { formaPagamento: "DINHEIRO", precisaTroco: selection.precisaTroco, trocoParaCentavos: selection.precisaTroco ? reaisToCentavos(selection.trocoValor) : null }
        : { formaPagamento: selection.formaPagamento };
      const result = await checkoutRequest<{ pedido: CheckoutOrder }>(`/api/pedidos/${order.id}`, payment, undefined, "PATCH");
      if (!validOrder(result.pedido) || result.pedido.id !== order.id) throw new Error("Resposta de pedido inválida.");
      onMethodChanged(result.pedido);
      setSelecting(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível alterar o pagamento.");
    } finally { lock.current = false; setBusy(false); }
  }
  if (selecting && canChange) {
    return <section className={styles.panel} aria-busy={busy}>
      <h2>Alterar forma de pagamento</h2>
      <p>Total: {new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(current.totalCentavos / 100)}</p>
      {blocked ? <>
        <p role="status">A troca está indisponível enquanto houver uma tentativa ativa ou situação incerta.</p>
        {view?.tentativa?.podeSolicitarCancelamento && <button className={styles.primary} type="button" disabled={busy}
          onClick={() => void cancelCurrentPix()}>Solicitar cancelamento do Pix</button>}
        <p role="alert" className={styles.error}>{error}</p>
      </>
        : <form onSubmit={event => { event.preventDefault(); void changeMethod(); }}>
          <PaymentOptions payment={selection} cardAvailable={cardAvailable} error={error} onChange={value => { setSelection(value); setError(""); }} />
          <button className={styles.primary} type="submit" disabled={busy}>Confirmar forma de pagamento</button>
        </form>}
      <button className={styles.primary} type="button" disabled={busy} onClick={() => { setSelecting(false); setError(""); }}>Voltar ao pagamento</button>
    </section>;
  }
  return <section className={styles.panel} aria-busy={busy}>
    <h2>{cash ? "Pedido criado" : current.formaPagamento === "PIX" ? "Pagamento via Pix" : "Pagamento com cartão"}</h2>
    <OrderTotals subtotal={current.subtotalCentavos ?? current.totalCentavos} fee={current.taxaEntregaCentavos ?? 0} total={current.totalCentavos} />
    <p role="status">{afterPaymentMessage ?? (approved ? "Pagamento aprovado." : cash ? "Pagamento em dinheiro no recebimento/retirada." : current.statusPagamento === "RECUSADO" ? "Pagamento recusado." : current.statusPagamento === "CANCELADO" ? "Pagamento cancelado ou expirado." : "Aguardando confirmação do pagamento.")}</p>
    {cardBlocked && !approved && <p className={styles.hint}>Cartão temporariamente indisponível para novos pagamentos.</p>}
    {canStart && current.formaPagamento === "CARTAO" && cardAvailable && <CardPayment total={current.totalCentavos} onSubmit={cardSubmit} />}
    {canStart && current.formaPagamento === "PIX" && pixEnvironment === "production" && <form onSubmit={event => {
      event.preventDefault();
      void pay({ payer: { email: email.trim() } });
    }}>
      <div className={styles.field}><label htmlFor="payment-email">E-mail do comprador</label>
        <input id="payment-email" name="paymentEmail" type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={busy} />
      </div>
      <button className={styles.primary} type="submit" disabled={busy}>Gerar Pix</button>
    </form>}
    {!cash && !approved && <p className={styles.hint}>Pedido criado. O preparo depende da confirmação do pagamento.</p>}
    {polling && <p className={styles.hint}>O estado do Pix é atualizado automaticamente.</p>}
    {polling && failure !== null && <p role="status">{failure === 401 ? "Sua sessão expirou. Identifique-se novamente." :
      [403, 404].includes(failure) ? "O pedido não está disponível para esta conta." :
      "Consulta temporariamente indisponível. Tentaremos novamente."}</p>}
    {polling && failure === null && !error && view?.tentativa?.codigoErro && <p role="status">A confirmação do provedor está pendente. Tentaremos novamente.</p>}
    {polling && expired && <p role="status">O prazo do código terminou. Estamos confirmando a situação do Pix.</p>}
    {view?.tentativa?.qrCode && !expired && current.statusPagamento === "PENDENTE" && <div className={styles.payment}>
      <p>Escaneie o QR Code ou copie o código Pix para realizar o pagamento.</p>
      {remaining !== null && <p>Validade do Pix: <time>{String(Math.floor(remaining / 60)).padStart(2,"0")}:{String(remaining % 60).padStart(2,"0")}</time></p>}
      {/* Base64 PNG validado pelo backend, fornecido exclusivamente pelo Mercado Pago. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {view.tentativa.qrCodeBase64 && <img className={styles.pixQr} src={`data:image/png;base64,${view.tentativa.qrCodeBase64}`} alt="QR Code Pix do pedido" />}
      <div className={styles.field}><label htmlFor="pix-code">Pix Copia e Cola</label><textarea id="pix-code" readOnly value={view.tentativa.qrCode} /></div>
      <button type="button" className={styles.primary} onClick={() => { void navigator.clipboard.writeText(view.tentativa!.qrCode!).then(() => setCopied(true)).catch(() => setError("Selecione o código e copie manualmente.")); }}>Copiar código Pix</button>
      <p role="status">{copied ? "Código Pix copiado." : ""}</p>
      {view.tentativa.ticketUrl && <a className={styles.back} href={view.tentativa.ticketUrl} target="_blank" rel="noopener noreferrer">Ver instruções do Pix</a>}
    </div>}
    {cardBlocked && !approved && <button type="button" className={styles.primary} disabled={busy} onClick={() => void pay()}>Verificar pagamento</button>}
    {canChange && <button type="button" className={styles.primary} disabled={busy} onClick={() => {
      setSelecting(true); setSelection(emptyPayment); setError("");
    }}>Alterar forma de pagamento</button>}
    {!cardBlocked && lastPayload && (!view?.tentativa || (view.tentativa.aguardando && view.tentativa.codigoErro)) && <button className={styles.primary} disabled={busy} onClick={() => void pay(lastPayload)}>Repetir mesma tentativa</button>}
    {!cash && !cardBlocked && view?.tentativa?.podeTentarNovamente && <button className={styles.primary} disabled={busy} onClick={newAttempt}>Gerar novo Pix</button>}
    {(cash || (current.formaPagamento === "PIX" && approved)) &&
      <a className={styles.primary} href={orderWhatsAppUrl(current.id)} target="_blank" rel="noopener noreferrer">Conversar pelo WhatsApp</a>}
    {(cash || approved) && <button className={styles.primary} onClick={onFinish}>Concluir pedido</button>}
    <p className={styles.error} role="alert">{error}</p>
  </section>;
}
