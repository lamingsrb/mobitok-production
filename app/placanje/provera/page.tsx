import { PaymentRecoveryPanel } from "@/components/payment-return-panel";
import type { Metadata } from "next";
export const metadata: Metadata = { title: "Provera plaćanja", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default function PaymentRecoveryPage() {
  return <PaymentRecoveryPanel />;
}
