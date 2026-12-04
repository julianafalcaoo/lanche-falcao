import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export type TelefoneBrasileiro = string & { readonly __telefoneBrasileiro: unique symbol };
export const MENSAGEM_CELULAR_INVALIDO = "Informe um celular brasileiro válido com DDD.";

/** Valida o plano de numeração; não comprova posse nem que a linha está ativa. */
export function normalizarTelefoneBrasileiro(value: unknown): TelefoneBrasileiro | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!input || input.length > 64 || !/^[+\d\s().-]+$/.test(input)) return null;
  const phone = parsePhoneNumberFromString(input, { defaultCountry: "BR", extract: false });
  if (!phone || phone.country !== "BR" || phone.ext || !phone.isValid() ||
      !/^[1-9][0-9]9[0-9]{8}$/.test(phone.nationalNumber) || phone.getType() !== "MOBILE") return null;
  return phone.number as TelefoneBrasileiro;
}
