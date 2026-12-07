import type { Metadata } from "next";
import GuestOrderCancel from "@/components/customer-order-cancel";

export const metadata: Metadata = {
  title: "Otkazivanje porudžbine",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function GuestOrderCancelPage() {
  return <GuestOrderCancel />;
}
