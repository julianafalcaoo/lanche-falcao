import { CartProvider } from "@/components/cart/cart-provider";

export default function ClientLayout({ children }: LayoutProps<"/">) {
  return <CartProvider>{children}</CartProvider>;
}
