"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { checkoutRequest, CheckoutRequestError } from "../checkout/payment-api";
import { dateTime, methodLabel, money, operationLabel, paymentLabel, statusLabel, typeLabel } from "@/lib/order-presentation";
import base from "../checkout/checkout-page.module.css";
import styles from "./admin.module.css";
import { OrderModal, type Order } from "./order-modal";

type Tab = "painel" | "clientes" | "pedidos";
interface Client { id: string; nome: string; telefone: string; telefoneVerificado: boolean; criadoEm: string; _count: { pedidos: number } }
interface Overview { pedidosHoje: number; aguardandoPreparo: number; emPreparo: number; concluidos: number; clientes: number; vendasPagas: number; vendasHoje: number }
interface Rows<T> { rows: T[]; more: boolean }

const filterOptions = [
  { key: "tipo", title: "Tipo", values: ["ENTREGA", "RETIRADA"], label: typeLabel },
  { key: "formaPagamento", title: "Pagamento", values: ["PIX", "DINHEIRO", "CARTAO"], label: methodLabel },
  { key: "statusPagamento", title: "Status financeiro", values: ["PENDENTE", "APROVADO", "RECUSADO", "CANCELADO", "ESTORNADO", "ESTORNADO_PARCIAL", "CONTESTADO"], label: paymentLabel },
  { key: "status", title: "Status operacional", values: ["PEDIDO_RECEBIDO", "EM_PREPARACAO", "PRONTO", "PRONTO_PARA_RETIRADA", "SAIU_PARA_ENTREGA", "ENTREGUE", "RETIRADO", "CANCELADO"], label: statusLabel },
] as const;

export function AdminPage() {
  const [session, setSession] = useState<"loading" | "guest" | "admin" | "error">("loading");
  const [tab, setTab] = useState<Tab>("painel");
  const [overview, setOverview] = useState<Overview>();
  const [clients, setClients] = useState<Rows<Client>>();
  const [orders, setOrders] = useState<Rows<Order>>();
  const [selected, setSelected] = useState<{ id: string; trigger: HTMLButtonElement }>();
  const ordersHeading = useRef<HTMLHeadingElement>(null);
  const dataRequest = useRef<AbortController | null>(null);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [version, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const handleError = useCallback((failure: unknown, login = false) => {
    if (!login && failure instanceof CheckoutRequestError && failure.status === 401) {
      dataRequest.current?.abort();
      setSession("guest"); setOverview(undefined); setClients(undefined); setOrders(undefined); setSelected(undefined);
      setError("Sua sessão administrativa expirou.");
    } else setError(failure instanceof Error ? failure.message : "Não foi possível concluir a operação.");
  }, []);
  const checkSession = useCallback((signal?: AbortSignal) => {
    void checkoutRequest("/api/admin/sessao", undefined, undefined, "GET", { signal }).then(() => {
      if (!signal?.aborted) setSession("admin");
    }, failure => {
      if (!signal?.aborted) setSession(failure instanceof CheckoutRequestError && failure.status === 401 ? "guest" : "error");
    });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => {
      controller.abort();
      dataRequest.current?.abort();
    };
  }, [checkSession]);

  useEffect(() => {
    if (session !== "admin") return;
    const controller = new AbortController();
    dataRequest.current = controller;
    const params = new URLSearchParams(filter);
    params.set("pagina", String(page));
    const get = <T,>() => checkoutRequest<T>(`/api/admin/${tab}?${params}`, undefined, undefined, "GET", { signal: controller.signal });
    const report = (failure: unknown) => { if (!controller.signal.aborted) handleError(failure); };
    if (tab === "painel") void get<Overview>().then(value => { if (!controller.signal.aborted) setOverview(value); }).catch(report);
    if (tab === "clientes") void get<Rows<Client>>().then(value => { if (!controller.signal.aborted) setClients(value); }).catch(report);
    if (tab === "pedidos") void get<Rows<Order>>().then(value => { if (!controller.signal.aborted) setOrders(value); }).catch(report);
    return () => controller.abort();
  }, [filter, handleError, page, session, tab, version]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true); setError("");
    try {
      await checkoutRequest("/api/admin/sessao", { login: fields.get("login"), senha: fields.get("senha") });
      form.reset(); setSession("admin");
    } catch (failure) { handleError(failure, true); }
    finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true); setError("");
    try {
      await checkoutRequest("/api/admin/sessao", {}, undefined, "DELETE");
      dataRequest.current?.abort();
      setSession("guest"); setOverview(undefined); setClients(undefined); setOrders(undefined); setSelected(undefined);
    } catch (failure) { handleError(failure); }
    finally { setBusy(false); }
  }
  function changeTab(next: Tab, params = "") {
    setTab(next); setFilter(params); setPage(1); setSelected(undefined); setError("");
    setOrders(undefined); setClients(undefined); reload(value => value + 1);
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams(filter);
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value) params.set(key, value);
      else params.delete(key);
    }
    changeTab(tab, params.toString());
  }
  async function refreshOrdersAndOverview() {
    dataRequest.current?.abort();
    const controller = new AbortController();
    dataRequest.current = controller;
    const params = new URLSearchParams(filter);
    params.set("pagina", String(page));
    const get = <T,>(path: string) => checkoutRequest<T>(path, undefined, undefined, "GET", { signal: controller.signal });
    const results = await Promise.allSettled([
      get<Rows<Order>>(`/api/admin/pedidos?${params}`).then(value => {
        if (!controller.signal.aborted) setOrders(value);
      }),
      get<Overview>("/api/admin/painel").then(value => {
        if (!controller.signal.aborted) setOverview(value);
      }),
    ]);
    if (controller.signal.aborted) return;
    for (const result of results) {
      if (result.status === "rejected" && result.reason instanceof CheckoutRequestError && result.reason.status === 401) throw result.reason;
    }
    if (results.some(result => result.status === "rejected")) {
      throw new Error("Não foi possível atualizar a listagem ou os indicadores.");
    }
  }

  return <main className={`container ${base.page} ${styles.page}`}>
    <h1>Administração</h1>
    {error && <p role="alert">{error}</p>}
    {session === "loading" && <p role="status">Verificando sessão…</p>}
    {session === "error" && <button type="button" onClick={() => void checkSession()}>Tentar consultar a sessão novamente</button>}
    {session === "guest" && <form className={`${base.panel} ${styles.login}`} onSubmit={login}>
      <h2>Entrar na administração</h2>
      <label>Login <input name="login" autoComplete="username" required maxLength={80} /></label>
      <label>Senha <input type="password" name="senha" autoComplete="current-password" required maxLength={256} /></label>
      <button className={base.primary} type="submit" disabled={busy}>Entrar</button>
    </form>}
    {session === "admin" && <>
      <nav aria-label="Administração" className={styles.actions}>
        <button type="button" aria-pressed={tab === "painel"} onClick={() => changeTab("painel")}>Painel</button>
        <button type="button" aria-pressed={tab === "clientes"} onClick={() => changeTab("clientes")}>Clientes</button>
        <button type="button" aria-pressed={tab === "pedidos"} onClick={() => changeTab("pedidos")}>Pedidos</button>
        <button type="button" disabled={busy} onClick={() => void logout()}>Sair</button>
      </nav>
      {tab === "painel" && (overview ? <dl className={styles.metrics}>
        {Object.entries({
          "Pedidos hoje": overview.pedidosHoje, "Aguardando preparo": overview.aguardandoPreparo, "Em preparo": overview.emPreparo,
          "Concluídos": overview.concluidos, "Clientes cadastrados": overview.clientes, "Vendas pagas": money(overview.vendasPagas),
          "Vendas pagas hoje": money(overview.vendasHoje),
        }).map(([label, value]) => <div key={label} className={base.panel}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl> : !error && <p role="status">Carregando indicadores…</p>)}
      {tab === "clientes" && <section className={base.panel}>
        <h2>Clientes</h2>
        <form className={styles.actions} onSubmit={search}>
          <label>Nome ou telefone <input name="busca" maxLength={100} defaultValue={new URLSearchParams(filter).get("busca") ?? ""} /></label>
          <button type="submit">Buscar</button>
        </form>
        {!clients && !error && <p role="status">Carregando clientes…</p>}
        {clients?.rows.length === 0 && <p>Nenhum cliente encontrado.</p>}
        <ul>{clients?.rows.map(client => <li className={styles.row} key={client.id}>
          <strong>{client.nome}</strong><p>{client.telefone} · {client.telefoneVerificado ? "Verificado" : "Pendente"} · {dateTime(client.criadoEm)}</p>
          <button type="button" onClick={() => changeTab("pedidos", new URLSearchParams({ cliente: client.id }).toString())}>
            Ver pedidos ({client._count.pedidos})
          </button>
        </li>)}</ul>
      </section>}
      {tab === "pedidos" && <section className={base.panel}>
        <h2 ref={ordersHeading} tabIndex={-1}>Pedidos</h2>
        <form key={filter} className={styles.actions} onSubmit={search}>
          <label>Data <input name="data" type="date" defaultValue={new URLSearchParams(filter).get("data") ?? ""} /></label>
          {filterOptions.map(option => <label key={option.key}>{option.title}
            <select name={option.key} defaultValue={new URLSearchParams(filter).get(option.key) ?? ""}>
              <option value="">Todos</option>
              {option.values.map(value => <option key={value} value={value}>{option.label(value)}</option>)}
            </select>
          </label>)}
          <button type="submit">Filtrar</button>
          {filter && <button type="button" onClick={() => changeTab("pedidos")}>Limpar filtros</button>}
        </form>
        {!orders && !error && <p role="status">Carregando pedidos…</p>}
        {orders?.rows.length === 0 && <p>Nenhum pedido encontrado.</p>}
        <ul>{orders?.rows.map(order => <li className={styles.row} key={order.id}>
          <strong>{order.cliente.nome} · {dateTime(order.criadoEm)}</strong>
          <p className={styles.identifier}>{order.id}</p>
          <p>{typeLabel(order.tipo)} · {methodLabel(order.formaPagamento)} · {money(order.totalCentavos)}</p>
          <p>{paymentLabel(order.statusPagamento)} · {operationLabel(order)}</p>
          <button type="button" aria-haspopup="dialog" onClick={event => setSelected({ id: order.id, trigger: event.currentTarget })}>Ver pedido</button>
        </li>)}</ul>
      </section>}
      {tab !== "painel" && <nav className={styles.actions} aria-label="Paginação administrativa">
        <button type="button" disabled={page === 1} onClick={() => setPage(current => current - 1)}>Anterior</button>
        <span>Página {page}</span>
        <button type="button" disabled={!(tab === "clientes" ? clients?.more : orders?.more)} onClick={() => setPage(current => current + 1)}>Próxima</button>
      </nav>}
      {selected && tab === "pedidos" && <OrderModal key={selected.id} id={selected.id} trigger={selected.trigger}
        fallbackFocus={ordersHeading}
        onClose={() => setSelected(undefined)} onSessionExpired={handleError} onUpdated={refreshOrdersAndOverview} />}
    </>}
  </main>;
}
