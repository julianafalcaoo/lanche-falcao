import { Icon } from "@/components/ui/icon";
import { catalogWhatsAppUrl } from "@/lib/whatsapp";

export function WhatsAppButton() {
  return <a className="whatsapp-button" href={catalogWhatsAppUrl()} target="_blank" rel="noopener noreferrer" aria-label="Falar pelo WhatsApp (abre em nova aba)"><Icon name="whatsapp" width={26} height={26} /></a>;
}
