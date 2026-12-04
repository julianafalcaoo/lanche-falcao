import type { Metadata } from "next";
import { connection } from "next/server";
import { academicPaymentDemo } from "@/server/mercado-pago/config";
import { CheckoutPage } from "@/components/checkout/checkout-page";

export const metadata: Metadata = { title: "Checkout | Lanche Falcão" };
export default async function Page() {
  await connection();
  return <CheckoutPage cardAvailable={false} academicDemo={academicPaymentDemo()} />;
}
