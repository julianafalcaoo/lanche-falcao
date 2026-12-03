"use client";

import { useEffect, useReducer, type SetStateAction } from "react";
import type { DeliveryAddress, OrderType } from "@/types/checkout";
import { emptyPayment, restorePayment, type PaymentDraft } from "@/lib/payment";

const STORAGE_KEY = "lanche-falcao:checkout";
const emptyAddress: DeliveryAddress = { postalCode: "", street: "", number: "", neighborhood: "", city: "", state: "", complement: "", reference: "" };
interface Draft extends PaymentDraft { orderType: OrderType | null; address: DeliveryAddress }
interface State extends Draft { ready: boolean; owner: string | null }
const emptyDraft: Draft = { orderType: null, address: emptyAddress, ...emptyPayment };
function readDraft(): Draft & { owner?: string } {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (!value || typeof value !== "object" || !("orderType" in value) || !("address" in value)) return emptyDraft;
    if (value.orderType !== null && value.orderType !== "pickup" && value.orderType !== "delivery") return emptyDraft;
    if (!value.address || typeof value.address !== "object") return emptyDraft;
    const address = { ...emptyAddress };
    for (const key of Object.keys(emptyAddress) as (keyof DeliveryAddress)[]) {
      const field = Reflect.get(value.address, key);
      if (typeof field !== "string" || field.length > (key === "postalCode" ? 9 : key === "state" ? 2 : 200)) return emptyDraft;
      address[key] = field;
    }
    const owner = "owner" in value && typeof value.owner === "string" ? value.owner : undefined;
    return { orderType: value.orderType, address, ...restorePayment(value as Record<string, unknown>), owner };
  } catch { return emptyDraft; }
}
type Action = { type: "restore"; draft: Draft & { owner?: string } } | { type: "bind"; owner: string | null } | { type: "orderType"; value: OrderType } | { type: "address"; value: SetStateAction<DeliveryAddress> } | { type: "payment"; value: PaymentDraft };
function reducer(state: State, action: Action): State {
  if (action.type === "restore") return { ...action.draft, owner: action.draft.owner ?? null, ready: true };
  if (action.type === "bind") {
    if (state.owner === action.owner) return state;
    return { ...(state.owner ? emptyDraft : state), ready: true, owner: action.owner };
  }
  if (action.type === "orderType") return { ...state, orderType: action.value };
  if (action.type === "payment") return { ...state, ...action.value };
  return { ...state, address: typeof action.value === "function" ? action.value(state.address) : action.value };
}
export function useCheckoutDraft(scope: string | null | undefined) {
  const [state, dispatch] = useReducer(reducer, { ...emptyDraft, ready: false, owner: null });
  useEffect(() => { dispatch({ type: "restore", draft: readDraft() }); }, []);
  useEffect(() => {
    if (state.ready && scope !== undefined && state.owner !== scope) dispatch({ type: "bind", owner: scope });
  }, [scope, state.ready, state.owner]);
  useEffect(() => {
    if (!state.ready || state.owner !== scope) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ owner: state.owner, orderType: state.orderType, address: state.address, formaPagamento: state.formaPagamento, precisaTroco: state.precisaTroco, trocoValor: state.trocoValor }));
    } catch { /* Keep the form usable when storage is unavailable. */ }
  }, [state, scope]);
  return {
    ...(state.owner && state.owner !== scope ? emptyDraft : state),
    ready: state.ready && (scope === undefined || state.owner === scope),
    setOrderType: (value: OrderType) => dispatch({ type: "orderType", value }),
    setAddress: (value: SetStateAction<DeliveryAddress>) => dispatch({ type: "address", value }),
    setPayment: (value: PaymentDraft) => dispatch({ type: "payment", value }),
  };
}
