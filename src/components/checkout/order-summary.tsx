import Link from "next/link";
import { deliveryFeeCents } from "@/lib/delivery";
import { products } from "@/data/menu";
import { useCart } from "@/components/cart/cart-provider";
import styles from "./checkout-page.module.css";

const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
export function OrderTotals({ subtotal, fee, total }: { subtotal: number; fee: number; total: number }) {
  return <dl className={styles.totals}>
    <div><dt>Subtotal dos produtos</dt><dd>{money(subtotal)}</dd></div>
    <div><dt>Taxa de entrega</dt><dd>{money(fee)}</dd></div>
    <div className={styles.total}><dt>Total</dt><dd>{money(total)}</dd></div>
  </dl>;
}
export function OrderSummary({ delivery }: { delivery: boolean }) {
  const { items, totalInCents } = useCart();
  const fee = deliveryFeeCents(delivery);
  return <aside className={styles.panel} aria-labelledby="summary-title">
    <div className={styles.summaryHeading}><h2 id="summary-title">Resumo do pedido</h2><Link href="/carrinho">Editar carrinho</Link></div>
    <ul className={styles.items}>{items.map((item) => {
      const product = products.find((product) => product.id === item.productId);
      return product ? <li key={item.productId}><div><strong>{product.name}</strong><span>Quantidade: {item.quantity}</span></div><span>{money(product.priceInCents * item.quantity)}</span></li> : null;
    })}</ul>
    <OrderTotals subtotal={totalInCents} fee={fee} total={totalInCents + fee} />
  </aside>;
}
