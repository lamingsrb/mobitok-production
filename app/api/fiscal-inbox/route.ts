import { after } from "next/server";
import { processFiscalInbox, receiveFiscalPdf } from "@/lib/server/fiscal-inbox";
import { apiError } from "@/lib/server/http";
import { HttpError } from "@/lib/server/supabase";

export const runtime = "nodejs";
export const maxDuration = 150;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function POST(request: Request) {
  try {
    const { number, status } = await receiveFiscalPdf(request);
    // A successful upload means the encrypted document is durable, not that email was delivered.
    if (number) after(async () => { await processFiscalInbox(number).catch(() => false); });
    return Response.json({ received: true, test: status === "tested" }, { headers });
  } catch (error) {
    if (error instanceof HttpError && error.status === 401)
      return new Response(null, { status: 401, headers: { ...headers, "WWW-Authenticate": 'Basic realm="MOBITOK"' } });
    return apiError(error);
  }
}

export const PUT = POST;
