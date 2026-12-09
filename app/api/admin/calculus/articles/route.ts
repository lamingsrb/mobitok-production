import { z } from "zod";
import { exportCalculusArticles } from "@/lib/server/calculus-articles";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { requireAdmin } from "@/lib/server/supabase";
import { SUPPLIER_CATALOGS } from "@/lib/supplier-source-types";

export const runtime = "nodejs";
// Ceo katalog (~40.000 artikala): čitanje po stranicama i pravljenje fajla.
export const maxDuration = 300;

const exportSchema = z.object({
  mode: z.literal("all", "Osvežite stranicu da biste izabrali dobavljača.").optional(),
  supplier: z.enum(["all", ...SUPPLIER_CATALOGS.map(({ id }) => id)], "Izaberite dobavljača.").default("all"),
  format: z.enum(["xls", "xlsx"], "Izaberite format fajla: .xls ili .xlsx."),
  kind: z.enum(["import", "review"]).default("import"),
});
const STREAM_CHUNK = 256 * 1024;

// Vercel ograničava nestrimovan odgovor na 4,5 MB, a .xls celog kataloga je veći.
function streamFile(file: Uint8Array<ArrayBuffer>) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= file.length) {
        controller.close();
        return;
      }
      const end = Math.min(offset + STREAM_CHUNK, file.length);
      controller.enqueue(file.subarray(offset, end));
      offset = end;
    },
  });
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const { supplier, format, kind } = await parseBody(request, exportSchema, 256);
    await rateLimit(request, "calculus-article-export", 30, actor.id);
    const result = await exportCalculusArticles({ supplier, format, kind, signal: request.signal });
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Export-Rows": String(result.rows),
      "X-Export-Skipped-Rows": String(result.skipped),
      "Access-Control-Expose-Headers": "Content-Disposition, X-Export-Rows, X-Export-Skipped-Rows",
    });
    if (!result.file) return new Response(null, { status: 204, headers });
    headers.set("Content-Type", result.contentType);
    headers.set("Content-Disposition", `attachment; filename="${result.fileName}"`);
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(streamFile(result.file), { headers });
  } catch (error) {
    return apiError(error);
  }
}
