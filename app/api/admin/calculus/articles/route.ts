import { z } from "zod";
import { exportCalculusArticles, listCalculusArticleBatches } from "@/lib/server/calculus-articles";
import { calculusArticleImportStatus, setCalculusArticleImport } from "@/lib/server/calculus-article-import";
import { calculusTransferReady } from "@/lib/server/calculus-transfer";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { HttpError, requireAdmin } from "@/lib/server/supabase";
import { SUPPLIER_CATALOGS } from "@/lib/supplier-source-types";

export const runtime = "nodejs";
// Ceo katalog (~40.000 artikala): čitanje po stranicama i pravljenje fajla.
export const maxDuration = 300;

const exportSchema = z.object({
  mode: z.literal("all", "Osvežite stranicu da biste izabrali dobavljača.").optional(),
  supplier: z.enum(["all", ...SUPPLIER_CATALOGS.map(({ id }) => id)], "Izaberite dobavljača.").default("all"),
  format: z.enum(["xls", "xlsx"], "Izaberite format fajla: .xls ili .xlsx."),
  kind: z.enum(["import", "review"]).default("import"),
  // Bez scope ostaje stari izvoz celog šifarnika (stari klijent u otvorenom tabu).
  scope: z.enum(["all", "new"]).optional(),
  batch: z.number().int().positive().max(2_147_483_647).optional(),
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

// Istorija paketa za odeljak Calculus: ukupno predatih šifara i poslednji paketi.
export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const [register, automatic] = await Promise.all([
      listCalculusArticleBatches(), calculusArticleImportStatus().catch(() => null),
    ]);
    return Response.json({ ...register, automatic }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

// Automatski unos novih artikala u Calculus.
export async function PUT(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const { automaticEnabled } = await parseBody(request, z.object({ automaticEnabled: z.boolean() }), 256);
    if (automaticEnabled && !calculusTransferReady()) throw new HttpError(409, "Veza sa Calculusom nije podešena.");
    await rateLimit(request, "calculus-article-import", 20, actor.id);
    await setCalculusArticleImport(actor.id, automaticEnabled);
    return Response.json({ automatic: await calculusArticleImportStatus() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const { supplier, format, kind, scope, batch } = await parseBody(request, exportSchema, 256);
    await rateLimit(request, "calculus-article-export", 30, actor.id);
    const result = await exportCalculusArticles({
      supplier, format, kind, actor: actor.id, signal: request.signal,
      scope: batch !== undefined ? { batch } : scope,
    });
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Export-Rows": String(result.rows),
      "X-Export-Skipped-Rows": String(result.skipped),
      "X-Export-Batch": result.batch === null ? "" : String(result.batch),
      "X-Export-Missing-Rows": String(result.missing),
      "Access-Control-Expose-Headers":
        "Content-Disposition, X-Export-Rows, X-Export-Skipped-Rows, X-Export-Batch, X-Export-Missing-Rows",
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
