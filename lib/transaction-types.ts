export type CardOperation = "captured" | "voided" | "refunded";
export type OperationState = "processing" | "uncertain" | "declined" | "confirmed";
export type Transaction = {
  orderId: string;
  reference: string;
  customer: string;
  method: "card" | "ips_qr" | "cod";
  status: string;
  orderStatus: string;
  amountMinor: number | null;
  currency: "RSD";
  createdAt: string;
  bankOrderId: string | null;
  transferReference: string | null;
  shippedAt: string | null;
  events: { at: string; label: string }[];
  actions: CardOperation[];
  request: { id: string; operation: CardOperation; state: OperationState; at: string } | null;
};
export type TransactionList = {
  rows: Transaction[];
  total: number;
  page: number;
  summary: Record<"attention" | "pending" | "authorized" | "paid" | "refunded", number>;
};
