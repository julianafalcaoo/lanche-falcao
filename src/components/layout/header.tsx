import Image from "next/image";
import Link from "next/link";
import { CartLink } from "@/components/cart/cart-link";
import { SearchBar } from "@/components/menu/search-bar";
export function Header({ search, onSearch }: { search: string; onSearch: (value: string) => void }) {
  return <header className="site-header" id="inicio"><div className="container header-inner">
    <a href="#inicio" className="brand">  <Image src="/images/logo-lanche-falcao.png" alt="Lanche Falcão" width={100} height={71} priority /></a>
    <SearchBar value={search} onChange={onSearch} />
    <nav className="header-actions" aria-label="Navegação principal">
      <a href="#cardapio" className="menu-link" aria-current="page">Cardápio</a>
      <Link href="/perfil" className="menu-link">Perfil</Link>
      <CartLink className="cart-button" />
    </nav>
  </div></header>;
}
