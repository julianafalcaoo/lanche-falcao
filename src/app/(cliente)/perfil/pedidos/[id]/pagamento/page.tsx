import { RecoverPayment } from "@/components/profile/recover-payment";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <RecoverPayment id={(await params).id} />;
}
