import { after } from "next/server";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";
import { orderManagementError, orderUnfulfilled, orderUnpaidCod, sendOrderCancellation } from "@/lib/server/order-management";
import { adminActionSchema } from "@/lib/server/validation";
import { PODRAZUMEVANA_PODESAVANJA, vazecaTabelaMarze } from "@/lib/server/pricing-defaults";
import { procurementError } from "@/lib/server/procurement";
import { calculusFulfillmentSettings, fulfillmentOrderOverview } from "@/lib/server/fulfillment";
import { runCatalogUpdateWorker } from "@/lib/server/catalog-nightly";
import { storedPostExpressMovement } from "@/lib/server/post-express-tracking";
import { visibleCalculusExport } from "@/lib/server/calculus";
import { calculusTransferReady, processCalculusQueue, removeCancelledCalculusDocuments } from "@/lib/server/calculus-transfer";

export const runtime = "nodejs";
export const maxDuration = 300;

async function catalogPricingPending(admin: ReturnType<typeof getAdminClient>) {
  try {
    const { data, error } = await admin.rpc("catalog_pricing_publication_status")
      .abortSignal(AbortSignal.timeout(3500));
    return error || !Array.isArray(data) ? null : data.length;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const admin = getAdminClient();
    const params = new URL(request.url).searchParams;
    const page = Number(params.get("page") ?? 0);
    const from = params.get("from"), to = params.get("to"), invoice = params.get("invoice");
    const method = params.get("method");
    const reference = params.get("reference");
    if (reference && !/^[A-Za-z0-9-]{1,80}$/.test(reference)) throw new HttpError(400, "Proverite broj porudžbine.");
    if (method && !["card", "ips_qr", "cod"].includes(method)) throw new HttpError(400, "Proverite način plaćanja.");
    const validDay = (day: string) => /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0, 10) === day;
    if ((from && !validDay(from)) || (to && !validDay(to)) || (from && to && from > to))
      throw new HttpError(400, "Proverite period porudžbina.");
    if (invoice && !/^(POS|IPS|WEB)-\d{1,9}$/.test(invoice)) throw new HttpError(400, "Proverite broj dokumenta.");
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) throw new HttpError(400, "Neispravna strana.");
    const orderQuery = admin
      .from("orders")
      .select(
        "id,reference,customer,total,subtotal,discount_percent,currency,status,demo,created_at,updated_at,payment_method,payment_status,delivery_fee_snapshot,payable_total,payment_confirmation_source,card_attempts:payment_attempts(gateway_order_id,status,purchase_time),bank_transfer:bank_transfer_payments(reference,expires_at,amount_minor,status),post_express:post_express_jobs(status,code,label_number:label->>number),post_tracking:post_express_tracking(shipment_number,movement),order_items(product_id,name,quantity,unit_price,line_total,stock_confirmation_required,supplier,supplier_label,supplier_sku),supplier_orders(status,supplier,supplier_label)",
        { count: "exact" },
      )
      .eq("card_attempts.environment", "production")
      .eq("card_attempts.test_mode", false);
    // Filter before pagination. PostgreSQL resolves both ends in local civil time.
    if (method) orderQuery.eq("payment_method", method);
    if (reference) orderQuery.eq("reference", reference);
    if (from) orderQuery.gte("created_at", from + " 00:00:00 Europe/Belgrade");
    if (to) orderQuery.lte("created_at", to + " 23:59:59.999999 Europe/Belgrade");
    if (invoice) {
      const matches = await admin.from("calculus_order_exports").select("order_id")
        .ilike("document_number", "FA " + invoice + "-%");
      if (matches.error) throw new HttpError(503, "Pretraga dokumenata trenutno nije dostupna.");
      if (matches.data.length) orderQuery.in("id", matches.data.map(row => row.order_id));
      else orderQuery.is("id", null);
    }
    const [orders, applications, products, orderCount, pendingCount] =
      await Promise.all([
        orderQuery
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(page * 100, page * 100 + 99),
        admin
          .from("b2b_applications")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(100),
        admin
          .from("products")
          .select("id", { count: "exact", head: true })
          .eq("active", true),
        admin.from("orders").select("id", { count: "exact", head: true }),
        admin
          .from("b2b_applications")
          .select("id", { count: "exact", head: true })
          .eq("status", "pending"),
      ]);
    if (
      [orders, applications, products, orderCount, pendingCount].some(
        (result) => result.error,
      )
    ) {
      throw new HttpError(503, "Pregled podataka trenutno nije dostupan.");
    }
    const orderRows = orders.data ?? [];
    const calculusConfigured = calculusTransferReady();
    const transferSignal = AbortSignal.any([request.signal, AbortSignal.timeout(2500)]);
    // Podesavanja cena vidi samo administrator; marza ne izlazi nigde drugde.
    const [settingsResult, calculusResult, queueResult, pricePublicationPending, fulfillmentRows, calculusAutomation, receiptMail] = await Promise.all([
      admin.from("shop_settings").select("*").eq("id", true).maybeSingle(),
      orderRows.length
        ? Promise.resolve(admin
          .from("calculus_order_exports")
          .select("order_id,state,document_id,document_number,buyer_status,updated_at")
          .in("order_id", orderRows.map((order) => order.id))
          .abortSignal(transferSignal))
          .catch(() => ({ data: null, error: true }))
        : null,
      orderRows.length
        ? Promise.resolve(admin
          .from("calculus_transfer_queue")
          .select("order_id,state,updated_at,last_error")
          .in("order_id", orderRows.map((order) => order.id))
          .in("state", ["pending", "processing", "blocked", "completed"])
          .abortSignal(transferSignal))
          .catch(() => ({ data: null, error: true }))
        : null,
      catalogPricingPending(admin),
      fulfillmentOrderOverview(admin, actor.id, orderRows.map(order => order.id)).catch(() => null),
      calculusFulfillmentSettings(admin).catch(() => null),
      orderRows.length ? Promise.resolve(admin.rpc("fiscal_mail_overview", {
        p_actor_id: actor.id, p_order_ids: orderRows.map(order => order.id),
      }).abortSignal(AbortSignal.timeout(4000))).catch(() => null) : null,
    ]);
    const { data: settingsRow, error: settingsReadError } = settingsResult;
    if (settingsReadError || !settingsRow)
      throw new HttpError(503, "Podešavanja prodavnice trenutno nisu dostupna.");
    const settings = { ...PODRAZUMEVANA_PODESAVANJA, ...(settingsRow ?? {}), margin_tiers: vazecaTabelaMarze(settingsRow.margin_tiers) };
    const calculusEnabled = calculusConfigured && !calculusResult?.error && !queueResult?.error;
    const mailByOrder = new Map<string, unknown>();
    if (!receiptMail?.error && Array.isArray(receiptMail?.data)) {
      for (const row of receiptMail.data) {
        const { order_id, status, attempted_at, accepted_at, updated_at, delivered_at } = row;
        mailByOrder.set(order_id, { order_id, status, attempted_at, accepted_at, updated_at, delivered_at });
      }
    }
    const calculusExports = new Map(calculusResult?.data?.map((record) =>
      [record.order_id, visibleCalculusExport(record)] as const));
    const queueStates = new Map(queueResult?.data?.map(record => [record.order_id, record.state] as const));
    const queuedExports = new Map(queueResult?.data?.filter(record => record.state !== "completed").map((record) => [record.order_id, {
      state: record.state === "blocked" ? "blocked" : "queued",
      updated_at: record.updated_at,
      issue: record.last_error,
      document_id: null,
    }] as const));
    // Supplier statistics belong to the procurement view, which loads them separately.
    // The legacy overview must not scan supplier_products before another admin tool opens.

    return Response.json(
      {
        counts: {
          products: products.count ?? 0,
          orders: orderCount.count ?? 0,
          filteredOrders: orders.count ?? 0,
          pendingB2b: pendingCount.count ?? 0,
        },
        orders: orderRows.map(({ supplier_orders, post_tracking, ...order }) => {
          // PostgREST returns one object here because order_id is the primary key.
          const tracked = post_tracking as unknown as { shipment_number: string; movement: unknown } | null;
          const eligible = !!fulfillmentRows && !fulfillmentRows.get(order.id)?.packed_at &&
            !calculusResult?.error && !queueResult?.error && orderUnfulfilled({ ...order, supplier_orders });
          const fulfillment = fulfillmentRows?.get(order.id) ?? null;
          const hasDocument = calculusExports.has(order.id);
          const queue = queueStates.get(order.id);
          const bankBlocks = order.payment_method !== "cod" && ["authorized", "paid", "review_required", "refund_pending"].includes(order.payment_status);
          return {
            ...order, supplier_orders, fulfillment,
            post_movement: tracked && tracked.shipment_number === fulfillment?.shipment_number
              ? storedPostExpressMovement(tracked.shipment_number, tracked.movement) : null,
            fiscal_mail: mailByOrder.get(order.id) ?? null,
            calculus_export: calculusExports.get(order.id) ?? queuedExports.get(order.id) ?? null,
            can_edit: eligible && !hasDocument && !queue && order.status === "received" && orderUnpaidCod(order),
            // Nacrt u Calculusu ne blokira otkazivanje (briše se posle otkazivanja); čeka se samo prenos u toku.
            can_cancel: eligible && calculusExports.get(order.id)?.state !== "sending" && queue !== "processing" && !bankBlocks,
          };
        }),
        calculusEnabled,
        fiscalInboxEnabled: true,
        calculusAutomation,
        applications: applications.data ?? [],
        settings,
        pricePublicationPending,
        supplier: null,
        demo: orderRows.some((order) => order.demo),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireAdmin(request);
    const body = await parseBody(request, adminActionSchema);
    await rateLimit(request, "admin-mutations", 120, user.id);
    const admin = getAdminClient();
    if (body.action === "edit_order") {
      const { data, error } = await getAdminClient(AbortSignal.timeout(10000)).rpc("admin_edit_order", {
        p_actor_id: user.id, p_order_id: body.orderId, p_expected_updated_at: body.expectedUpdatedAt,
        p_customer: body.customer, p_items: body.items,
      });
      if (error) return orderManagementError(error.message);
      if (!data?.updated_at) throw new HttpError(503, "Potvrda izmene nije dostupna. Osvežite porudžbine.");
      return Response.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "set_preparation_mode") {
      const { data, error } = await admin
        .from("shop_settings")
        .update({ preparation_mode: body.enabled, updated_at: new Date().toISOString(), updated_by: user.id })
        .eq("id", true)
        .select("preparation_mode")
        .single();
      if (error) throw new HttpError(503, "Rezim prodavnice nije promenjen. Pokusajte ponovo.");
      return Response.json({ preparationMode: data.preparation_mode }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "update_delivery") {
      const { data, error } = await admin
        .from("shop_settings")
        .update({
          delivery_courier: body.deliveryCourier ?? "",
          delivery_time: body.deliveryTime ?? "",
          delivery_fee: body.deliveryFee,
          delivery_free_over: body.deliveryFreeOver,
          updated_at: new Date().toISOString(),
          updated_by: user.id,
        })
        .eq("id", true)
        .select("delivery_courier,delivery_time,delivery_fee,delivery_free_over")
        .abortSignal(AbortSignal.timeout(8000))
        .single();
      if (error || !data)
        throw new HttpError(503, "Podešavanja dostave nisu sačuvana. Pokušajte ponovo.");
      return Response.json({
        delivery: {
          deliveryCourier: data.delivery_courier,
          deliveryTime: data.delivery_time,
          deliveryFee: data.delivery_fee === null ? null : Number(data.delivery_fee),
          deliveryFreeOver: data.delivery_free_over === null ? null : Number(data.delivery_free_over),
        },
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "update_settings") {
      const { error: settingsError } = await admin
        .from("shop_settings")
        .update({
          margin_tiers: body.marginTiers,
          vat_percent: body.vatPercent,
          discount_guest_percent: body.discountGuestPercent,
          discount_person_percent: body.discountPersonPercent,
          discount_company_percent: body.discountCompanyPercent,
          round_to: body.roundTo,
          contact_phone: body.contactPhone,
          contact_email: body.contactEmail,
          contact_hours: body.contactHours,
          ...(body.deliveryCourier === undefined ? {} : { delivery_courier: body.deliveryCourier }),
          ...(body.deliveryFee === undefined ? {} : { delivery_fee: body.deliveryFee }),
          ...(body.deliveryFreeOver === undefined ? {} : { delivery_free_over: body.deliveryFreeOver }),
          ...(body.deliveryTime === undefined ? {} : { delivery_time: body.deliveryTime }),
          company_name: body.companyName,
          company_short_name: body.companyShortName,
          company_started_on: body.companyStartedOn || null,
          company_activity: body.companyActivity,
          company_pib: body.companyPib,
          company_registration_number: body.companyRegistrationNumber,
          company_address: body.companyAddress,
          updated_at: new Date().toISOString(),
          updated_by: user.id,
        })
        .eq("id", true)
        .abortSignal(AbortSignal.timeout(8000))
        .select("id")
        .single();
      if (settingsError)
        throw new HttpError(503, "Podešavanja nisu sačuvana. Pokušajte ponovo.");
      // The settings update wrote the durable revision in the same transaction.
      // This is only a fast wake-up. The existing scheduler picks work up even
      // when the browser closes or this invocation never reaches the worker.
      const pricePublicationPending = await catalogPricingPending(admin);
      if (pricePublicationPending !== null && pricePublicationPending > 0)
        after(() => runCatalogUpdateWorker({ pricingOnly: true }).catch(() => {
          console.error("Brzo pokretanje objave cena nije uspelo. Posao ostaje sačuvan.");
        }));
      return Response.json(
        { result: { saved: true, pricePublicationPending } },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const { data, error } =
      body.action === "review_b2b"
        ? await admin.rpc("admin_review_b2b", {
            p_actor_id: user.id,
            p_application_id: body.applicationId,
            p_status: body.status,
            p_discount: body.discountPercent,
          })
        : await admin.rpc("admin_update_order", {
            p_actor_id: user.id,
            p_order_id: body.orderId,
            p_status: body.status,
          });
    if (error?.message.includes("NOT_FOUND"))
      throw new HttpError(404, "Traženi zapis ne postoji.");
    if (error) {
      if (body.action === "update_order") return orderManagementError(error.message);
      procurementError(error.message);
    }
    if (body.action === "update_order" && body.status === "reviewing" &&
      typeof data?.from === "string" && data.from !== "reviewing" && calculusTransferReady()) {
      after(() => processCalculusQueue(1).catch(() => {
        console.error("Pokretanje Calculus reda nije uspelo. Red ostaje sačuvan.");
      }));
    }
    // Mejl o otkazivanju ide samo kada porudzbina tek sada postaje otkazana. Prethodni
    // status ('from') funkcija cita pod zakljucavanjem reda (202610180004), pa ni ponovljen
    // ni istovremen zahtev ne salje drugi mejl (pregled 18.10.2026). Bez 'from' mejla nema.
    // Kupac dobija mejl posle odgovora, kao potvrdu porudzbine; neuspeh slanja
    // se samo belezi i ne vraca otkazivanje. Demo porudzbine nemaju pravog kupca.
    const otkazujeSe =
      body.action === "update_order" &&
      body.status === "cancelled" &&
      typeof data?.from === "string" &&
      data.from !== "cancelled";
    if (otkazujeSe && !data?.demo) {
      const orderId = body.orderId;
      const referenca = String(data?.reference ?? "");
      after(() => sendOrderCancellation(orderId, referenca));
      if (calculusTransferReady()) after(() => removeCancelledCalculusDocuments(2).then(() => undefined, () => {
        console.error("Brisanje nacrta otkazane porudžbine iz Calculusa nije uspelo. Pokušaće se ponovo.");
      }));
    }
    return Response.json(
      { result: data },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
