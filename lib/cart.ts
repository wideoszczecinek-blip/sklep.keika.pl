/**
 * Shared cart data layer (localStorage-backed) used by the homepage's
 * embedded configurator (app/page.tsx) and the /koszyk review page.
 *
 * This is the first real writer of this storage key on the site - before
 * this, the header's "Koszyk" badge only ever read (never wrote) a handful
 * of guessed localStorage keys, and #koszyk pointed nowhere. Checkout
 * itself is still single-order/Stripe (see app/api/orders/create) - /koszyk
 * is a real multi-item review/edit list for now, checkout-per-item until
 * a real multi-item order endpoint exists.
 */

import { applyPromoToPrice, isPromoActive, readCachedPromoPreview } from "@/lib/promo";

/** product_slug values app/koszyk/page.tsx's buildQuotePayloadFromCart()
 * adds alongside the real product positions when it saves a quote (a
 * discount code, the oversized-parcel surcharge, cash-on-delivery fee, the
 * combined-perimeter savings line) - not real products. Anything that turns
 * saved quote positions back into real CartLineItems (the resume-link flow,
 * lib/rescue.ts's mapQuoteToResumeState()) must skip every one of these:
 * the cart page already recomputes each of them live from its own current
 * state (discount code, delivery method, actual cart contents) rather than
 * trusting a stored snapshot amount, so re-adding them as literal cart
 * items doubles them up as fake "products" - real bug report 2026-09-09,
 * only "rabat"/"rabat-ratunek" were being skipped, not the other four.
 * Keep this in sync with buildQuotePayloadFromCart()'s own position ids. */
export const NON_PRODUCT_POSITION_SLUGS: ReadonlySet<string> = new Set([
  "rabat",
  "rabat-ratunek",
  "rabat-polecenie",
  "rabat-pakiet",
  "doplata-przesylka-dlugosciowa",
  "koszt-dostawy",
  "doplata-platnosc-za-pobraniem",
  "oszczednosc-obwod-moskitiery",
  "doplata-ekspres",
]);

import type { SsSupplierOrder } from "@/features/rolety/ss-options";
import { readZaluzjaDetailGroups, readZaluzjaDrawing, type ZaluzjaDetailGroup, type ZaluzjaDrawingData } from "@/features/rolety/zaluzja-drawing-data";

export type CartLineItem = {
  id: string;
  productSlug: string;
  productLabel: string;
  hardwareLabel: string;
  meshLabel: string;
  widthMm: number;
  heightMm: number;
  qty: number;
  price: number; // per-unit price
  total: number; // price * qty
  imageUrl?: string;
  createdAt: string;
  /** One-time oversized-parcel surcharge (zł) this item's dimensions require,
   * 0/undefined if none. Charged once per order, not once per item - see
   * app/koszyk/page.tsx. */
  oversizeSurchargeAmount?: number;
  /** Plisy (2026-10-01): łączna szerokość okna podzielonego na dwie plisy -
   * widthMm/qty to już same plisy (połowa szerokości, 2 szt. na okno). */
  splitFromWidthMm?: number;
  /** Plisy: klientowi wyświetliła się informacja o możliwym ugięciu profilu
   * (nasze wewnętrzne potwierdzenie - trafia do wyceny/zamówienia w CRM). */
  sagNoticeShown?: boolean;
  sagLimitMm?: number;
  /** Żaluzje (2026-10-17): zmierzony wymiar (szyba / skrzydło / wnęka) -
   * widthMm/heightMm to już wymiar żaluzji - i notatka produkcyjna z
   * przeliczeniem. Brak = wymiar żaluzji podany wprost (albo stara pozycja). */
  measuredWidthMm?: number;
  measuredHeightMm?: number;
  measureNote?: string;
  /** Żaluzje: zamówienie u dostawcy Sun & Shade (wszystkie pola formularza
   * id[attr]=v + czytelne linie dla biura), opis opcji i dopłat. */
  supplier?: SsSupplierOrder;
  optionsNote?: string;
  extrasNote?: string;
  /** Żaluzje: nawiewnik, pakiet po podniesieniu (mm), zdjęcie modelu do podglądu. */
  hasVent?: boolean;
  stackMm?: number;
  /** Żaluzje, na ścianę: miejsce nad wnęką wliczone w wysokość (mm). */
  spaceAboveMm?: number;
  previewImageUrl?: string;
  /** Wizualizator „Twoje okno” (1.11.2026): token wizualizacji, z której przyszła pozycja - KPI testu A/B. */
  wizToken?: string;
  /** Żaluzje: rysunek z wyborów klienta i szczegóły pozycji w grupach. */
  drawing?: ZaluzjaDrawingData;
  detailGroups?: ZaluzjaDetailGroup[];
  /** rolety-dachowe only: the chosen window model ("Velux MK04") or "Wymiar
   * własny" for a manual entry - undefined for other products. Additive/
   * optional so existing stored items from before this field existed still
   * parse fine. */
  modelLabel?: string;
  /** plisy only: the chosen mounting type ("Bezinwazyjny") - undefined for
   * other products and for plisy items added before this field existed
   * (mount_options may also be empty on the CRM profile, skipping the step
   * entirely). Additive/optional, same convention as modelLabel above. */
  mountLabel?: string;
  /** plisy only: real hex colours of the chosen fabric/hardware, so
   * /koszyk can render the same tinted PlisaPreview thumbnail as the
   * configurator instead of a plain/blank icon. Undefined for other
   * products and for plisy items added before this field existed (falls
   * back to the plain thumb, same convention as imageUrl/mountLabel). */
  fabricColor?: string;
  hardwareColor?: string;
  /** rolety-dachowe only (2026-09-18): the library id of the chosen window
   * (0/undefined for a manual size), whether the library flags its size as
   * verified, the handle count on the bottom bar, free-text notes, the
   * nameplate photo the customer uploaded (CRM attachment id) and the
   * "nie ma mojego okna" request - all carried to the CRM quote/order. */
  windowLibraryId?: number;
  windowCertain?: boolean;
  bracketCount?: 1 | 2;
  notes?: string;
  nameplateAttachmentId?: string;
  missingModelRequest?: {
    producer: string;
    model: string;
    dimensionAMm: number;
    dimensionBMm: number;
    attachmentIds: string[];
    aiProducer?: string;
    aiModel?: string;
    aiConfidence?: string;
  };
};

export type CartSummary = {
  items: number;
  total: number;
};

export const CART_STORAGE_KEY = "keika_cart";
const CART_LEGACY_STORAGE_KEYS = ["shop_cart", "cart"];

function readCartRows(): unknown[] {
  if (typeof window === "undefined") return [];

  const keys = [CART_STORAGE_KEY, ...CART_LEGACY_STORAGE_KEYS];
  let parsed: unknown = null;
  for (const key of keys) {
    const raw = window.localStorage.getItem(key);
    if (!raw) continue;
    try {
      parsed = JSON.parse(raw);
      break;
    } catch {
      // ignore invalid json
    }
  }
  if (!parsed) return [];
  return Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : [];
}

function readMissingModelRequest(value: unknown): CartLineItem["missingModelRequest"] {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const producer = String(raw.producer ?? "").trim();
  const model = String(raw.model ?? "").trim();
  if (!producer && !model) return undefined;
  return {
    producer,
    model,
    dimensionAMm: Number(raw.dimensionAMm ?? 0) || 0,
    dimensionBMm: Number(raw.dimensionBMm ?? 0) || 0,
    attachmentIds: Array.isArray(raw.attachmentIds) ? raw.attachmentIds.map((id) => String(id)).filter(Boolean) : [],
    aiProducer: raw.aiProducer ? String(raw.aiProducer) : undefined,
    aiModel: raw.aiModel ? String(raw.aiModel) : undefined,
    aiConfidence: raw.aiConfidence ? String(raw.aiConfidence) : undefined,
  };
}

function readSupplierOrder(raw: unknown): SsSupplierOrder | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const options = row.options && typeof row.options === "object" ? (row.options as Record<string, unknown>) : null;
  if (!options) return undefined;
  const cleanOptions: Record<string, string> = {};
  for (const [key, value] of Object.entries(options)) cleanOptions[String(key)] = String(value);
  const lines = Array.isArray(row.lines)
    ? row.lines
        .filter((line): line is Record<string, unknown> => Boolean(line) && typeof line === "object")
        .map((line) => ({
          attr: String(line.attr ?? ""),
          ssLabel: String(line.ssLabel ?? ""),
          v: String(line.v ?? ""),
          ssText: String(line.ssText ?? ""),
          applies: line.applies !== false,
        }))
    : [];
  return {
    name: String(row.name ?? "Sun & Shade"),
    productId: Number(row.productId ?? 0) || 0,
    ssTitle: String(row.ssTitle ?? ""),
    widthMm: Number(row.widthMm ?? 0) || 0,
    heightMm: Number(row.heightMm ?? 0) || 0,
    options: cleanOptions,
    lines,
    ...(row.ladder ? { ladder: String(row.ladder).slice(0, 40) } : {}),
  };
}

/** Górny limit sztuk w jednej pozycji koszyka (AGN-674, 1.11.2026): pole ilości
 * przyjęło kiedyś 7766279631452241920 szt. i koszyk na 10^19 zł psuł analizy. */
export const CART_QTY_MAX = 999;

export function readCartItems(): CartLineItem[] {
  return readCartRows()
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .map((row) => {
      const qtyRaw = Number(row.qty ?? row.quantity ?? row.count ?? 1);
      const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.min(CART_QTY_MAX, qtyRaw) : 1;
      const price = Number(row.price ?? row.unit_price ?? row.unitPrice ?? 0) || 0;
      const explicitTotal = Number(row.total ?? row.line_total ?? row.price_total ?? NaN);
      const total = Number.isFinite(explicitTotal) && !(qtyRaw > CART_QTY_MAX) ? explicitTotal : price * qty;
      return {
        id: String(row.id ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`),
        productSlug: String(row.productSlug ?? ""),
        productLabel: String(row.productLabel ?? "Produkt"),
        hardwareLabel: String(row.hardwareLabel ?? ""),
        meshLabel: String(row.meshLabel ?? ""),
        widthMm: Number(row.widthMm ?? 0) || 0,
        heightMm: Number(row.heightMm ?? 0) || 0,
        qty,
        price,
        total: Number.isFinite(total) ? total : 0,
        imageUrl: row.imageUrl ? String(row.imageUrl) : undefined,
        createdAt: String(row.createdAt ?? new Date().toISOString()),
        oversizeSurchargeAmount: Number(row.oversizeSurchargeAmount ?? 0) || 0,
        modelLabel: row.modelLabel ? String(row.modelLabel) : undefined,
        mountLabel: row.mountLabel ? String(row.mountLabel) : undefined,
        measuredWidthMm: Number(row.measuredWidthMm ?? 0) > 0 ? Number(row.measuredWidthMm) : undefined,
        measuredHeightMm: Number(row.measuredHeightMm ?? 0) > 0 ? Number(row.measuredHeightMm) : undefined,
        measureNote: row.measureNote ? String(row.measureNote).slice(0, 300) : undefined,
        supplier: readSupplierOrder(row.supplier),
        optionsNote: row.optionsNote ? String(row.optionsNote).slice(0, 600) : undefined,
        extrasNote: row.extrasNote ? String(row.extrasNote).slice(0, 600) : undefined,
        hasVent: row.hasVent === true ? true : undefined,
        stackMm: Number(row.stackMm ?? 0) > 0 ? Number(row.stackMm) : undefined,
        spaceAboveMm: row.spaceAboveMm !== undefined && row.spaceAboveMm !== null && Number(row.spaceAboveMm) >= 0 ? Number(row.spaceAboveMm) : undefined,
        previewImageUrl: row.previewImageUrl ? String(row.previewImageUrl) : undefined,
        wizToken: /^[a-f0-9]{32}$/.test(String(row.wizToken ?? "")) ? String(row.wizToken) : undefined,
        drawing: readZaluzjaDrawing(row.drawing),
        detailGroups: readZaluzjaDetailGroups(row.detailGroups),
        splitFromWidthMm: Number(row.splitFromWidthMm ?? 0) > 0 ? Number(row.splitFromWidthMm) : undefined,
        sagNoticeShown: row.sagNoticeShown === true ? true : undefined,
        sagLimitMm: Number(row.sagLimitMm ?? 0) > 0 ? Number(row.sagLimitMm) : undefined,
        fabricColor: row.fabricColor ? String(row.fabricColor) : undefined,
        hardwareColor: row.hardwareColor ? String(row.hardwareColor) : undefined,
        // rolety-dachowe extras (2026-09-18) - round-tripped as stored.
        windowLibraryId: Number(row.windowLibraryId ?? 0) > 0 ? Number(row.windowLibraryId) : undefined,
        windowCertain: typeof row.windowCertain === "boolean" ? row.windowCertain : undefined,
        bracketCount: Number(row.bracketCount) === 2 ? 2 : Number(row.bracketCount) === 1 ? 1 : undefined,
        notes: row.notes ? String(row.notes).slice(0, 500) : undefined,
        nameplateAttachmentId: row.nameplateAttachmentId ? String(row.nameplateAttachmentId) : undefined,
        missingModelRequest: readMissingModelRequest(row.missingModelRequest),
      } satisfies CartLineItem;
    });
}

export function writeCartItems(items: CartLineItem[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify({ items }));
  for (const key of CART_LEGACY_STORAGE_KEYS) {
    window.localStorage.removeItem(key);
  }
  window.dispatchEvent(new Event("keika-cart-updated"));
}

/** True when `items` already contains a line functionally identical to
 * `candidate` (same product/specs/qty/price, ignoring the random `id`) -
 * used by the resume flows (?resume_token= on the homepage, /wizyta/<code>)
 * to avoid duplicating a cart line that's already there. Real bug found
 * live 2026-09-06: reopening a saved link on the *same* device/tab that
 * never lost its cart re-added every restored item on top of what was
 * already there, silently doubling the cart. Deliberately NOT used by the
 * real "Dodaj do koszyka" button - two genuinely separate clicks with
 * identical specs are two real order lines (e.g. two matching windows), not
 * a duplicate to collapse. */
export function findEquivalentCartItem(items: CartLineItem[], candidate: CartLineItem): CartLineItem | undefined {
  return items.find(
    (item) =>
      item.productSlug === candidate.productSlug &&
      item.hardwareLabel === candidate.hardwareLabel &&
      item.meshLabel === candidate.meshLabel &&
      item.widthMm === candidate.widthMm &&
      item.heightMm === candidate.heightMm &&
      item.qty === candidate.qty &&
      Math.abs(item.total - candidate.total) < 0.01 &&
      (item.modelLabel || "") === (candidate.modelLabel || "") &&
      (item.mountLabel || "") === (candidate.mountLabel || "") &&
      (item.notes || "") === (candidate.notes || ""),
  );
}

/** source "restore" = pozycja wraca z zapisanego linku (?resume_token=,
 * /wizyta/<kod>, mail "Twój koszyk"). To nie jest nowe dodanie do koszyka:
 * nie leci Meta AddToCart, a do CRM idzie "cart_restore" zamiast
 * "add_to_cart" - wcześniej każdy powrót z linku zawyżał lejek i uczył Metę
 * na fałszywym sygnale (analiza 01.10: 22 z 82 "dodań" w 3 dni to powroty,
 * kupiły z nich 2 osoby). */
export function addCartItem(item: CartLineItem, options?: { source?: "add" | "restore" }): CartLineItem[] {
  const items = [...readCartItems(), item];
  writeCartItems(items);
  if (options?.source === "restore") {
    void trackCartEventToCrm("cart_restore", item.productSlug, item, items);
    return items;
  }
  clearConfiguratorDraft(item.productSlug);
  // Meta AddToCart - jedyny wspólny punkt dodania pozycji (homepage +
  // "Edytuj pozycję" na /koszyk idzie przez updateCartItemConfig, nie tędy).
  void import("@/lib/tracking")
    .then(({ track }) => {
      track("AddToCart", {
        value: item.total,
        currency: "PLN",
        content_ids: [item.productSlug],
        content_name: item.productLabel,
        content_type: "product",
        contents: [{ id: item.productSlug, quantity: item.qty, item_price: item.price }],
        num_items: item.qty,
      });
    })
    .catch(() => {
      /* tracking never blocks the cart */
    });
  void trackCartEventToCrm("add_to_cart", item.productSlug, item, items);
  // Mądry asystent (lib/assistant.ts) - moment „masz więcej okien?”.
  try {
    window.dispatchEvent(new CustomEvent("keika:cart-added", { detail: { productSlug: item.productSlug, qty: item.qty, count: items.length } }));
  } catch {
    // poza przeglądarką nic do zrobienia
  }
  return items;
}

/** Szkice konfiguratorów (kroki zapamiętane na tydzień dla klienta, który
 * wyszedł zmierzyć okno) - klucze jak DRAFT_STORAGE_KEY w
 * features/{plisy,plisy-dachowe,rolety-dachowe}/ConfiguratorPanel.tsx.
 * Właściciel, 2026-10-01: po usunięciu pozycji z koszyka i powrocie na kartę
 * produktu konfigurator był wypełniony - szkic przetrwał dodanie do koszyka
 * (a "Wyceń nową" też startowała z wypełnionymi krokami). Szkic ma sens
 * tylko do chwili, gdy konfiguracja trafi do koszyka; potem go kasujemy.
 * "Wyceń podobną" nie korzysta ze szkicu - dostaje ostatnią konfigurację
 * wprost przez initialValues. */
const CONFIGURATOR_DRAFT_KEYS: Record<string, string> = {
  plisy: "keika_plisy_draft_v1",
  "plisy-dachowe": "keika_pd_draft_v1",
  "rolety-dachowe": "keika_rd_draft_v1",
  "rolety-dzien-noc": "keika_rolety_dn_draft_v1",
  "rolety-tradycyjne": "keika_rolety_trad_draft_v1",
  zaluzje: "keika_zaluzje_draft_v1",
};

function clearConfiguratorDraft(productSlug: string): void {
  const key = CONFIGURATOR_DRAFT_KEYS[productSlug];
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* private mode - szkicu i tak nie było */
  }
}

export function clearCart(): void {
  const slugs = new Set(readCartItems().map((item) => item.productSlug));
  writeCartItems([]);
  slugs.forEach((slug) => clearConfiguratorDraft(slug));
}

export function removeCartItem(id: string): CartLineItem[] {
  const removed = readCartItems().find((item) => item.id === id);
  const items = readCartItems().filter((item) => item.id !== id);
  writeCartItems(items);
  if (removed) {
    clearConfiguratorDraft(removed.productSlug);
    void trackCartEventToCrm("remove_from_cart", removed.productSlug, removed, items);
  }
  return items;
}

/** Separate from the Meta AddToCart tracking above (which only reaches
 * Meta's own dashboard) - this is the CRM's own visitor-tracking table, so
 * cart abandonment ("do którego miejsca dochodzą") is actually queryable
 * in-house, not just visible as an aggregate ad-platform funnel number. */
function trackCartEventToCrm(eventName: string, productSlug: string, item: CartLineItem, cartItems?: CartLineItem[]): void {
  if (typeof window === "undefined") return;
  // Cały koszyk po zmianie (liczba pozycji + kwota) - dashboard CRM pokazuje
  // przy osobie online "ile ma w koszyku" jeszcze zanim powstanie wycena.
  const cartSnapshot = Array.isArray(cartItems) ? cartItems : readCartItems();
  const cartTotal = Math.round(cartSnapshot.reduce((sum, entry) => sum + (Number(entry.total) || 0), 0) * 100) / 100;
  const cartPositions = cartSnapshot.length;
  // Pozycje koszyka trzymają cenę regularną, a klient widzi cenę po SEZON20 -
  // do CRM idą obie, żeby tooltip "osoby online" pokazywał tę, którą klient
  // ma przed oczami (właściciel, 2026-09-26).
  const promoPreview = isPromoActive() ? readCachedPromoPreview() : null;
  const cartTotalPayable = promoPreview
    ? Math.round((applyPromoToPrice(cartTotal, promoPreview) ?? cartTotal) * 100) / 100
    : cartTotal;
  let sessionToken = "";
  try {
    sessionToken = window.sessionStorage.getItem("keika_shop_session_token") || "";
  } catch {
    // sessionStorage niedostępny - event i tak poleci bez grupowania w sesję.
  }
  void import("@/lib/shop-public")
    .then(({ trackStorefrontEvent }) =>
      trackStorefrontEvent({
        event_name: eventName,
        event_label: productSlug,
        page_slug: window.location.pathname + window.location.search,
        session_token: sessionToken,
        device_type: window.innerWidth < 768 ? "mobile" : "desktop",
        meta: {
          product_slug: productSlug,
          qty: item.qty,
          total: item.total,
          cart_total: cartTotal,
          cart_total_payable: cartTotalPayable,
          cart_positions: cartPositions,
        },
      }),
    )
    .catch(() => {
      /* tracking never blocks the cart */
    });
}

export function updateCartItemQty(id: string, qty: number): CartLineItem[] {
  const safeQty = Math.min(CART_QTY_MAX, Math.max(1, Math.round(qty) || 1));
  const items = readCartItems().map((item) =>
    item.id === id ? { ...item, qty: safeQty, total: item.price * safeQty } : item,
  );
  writeCartItems(items);
  const changed = items.find((item) => item.id === id);
  if (changed) {
    void trackCartEventToCrm("cart_qty_change", changed.productSlug, changed, items);
  }
  return items;
}

/** Replaces a cart item's whole configuration (color/mesh/dimensions/qty/
 * price/...) in place, keeping its id and position - used by /koszyk's
 * "Edytuj pozycję" modal, unlike updateCartItemQty above which only ever
 * touches quantity. */
export function updateCartItemConfig(
  id: string,
  patch: Omit<CartLineItem, "id" | "productSlug" | "productLabel" | "createdAt">,
): CartLineItem[] {
  const items = readCartItems().map((item) => (item.id === id ? { ...item, ...patch } : item));
  writeCartItems(items);
  const edited = items.find((item) => item.id === id);
  if (edited) {
    void trackCartEventToCrm("cart_edit_position", edited.productSlug, edited, items);
  }
  return items;
}

export function summarizeCartItems(items: CartLineItem[]): CartSummary {
  let count = 0;
  let total = 0;
  for (const item of items) {
    count += item.qty;
    total += item.total;
  }
  return { items: Math.max(0, Math.round(count)), total: Math.max(0, total) };
}

/** One-time oversized-parcel surcharge for the whole cart: the highest tier
 * required by any single item, charged once per order - not summed per item.
 * Mirrors what the cart page's own checkout total already adds on top of
 * the item subtotal (see koszyk/page.tsx's "Razem" row), shared here so
 * every other place that shows a cart total (e.g. the header mini-cart
 * badge) can include it too instead of quietly under-counting. */
export function calcCartOversizeSurcharge(items: CartLineItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.oversizeSurchargeAmount || 0), 0);
}

export function readCartSummary(): CartSummary {
  return summarizeCartItems(readCartItems());
}

/** Real "wspólne rozliczenie obwodu" savings across ALL moskitiery-ramkowe
 * items in the cart - same mechanism as the Allegro configurator's own
 * order pricing (product-configurator-shell.tsx's summarizeCombinedPricing):
 * perimeter billing rounds UP to each started meter, so combining multiple
 * frames' perimeters BEFORE rounding (instead of rounding each standalone)
 * can only ever need the same or fewer whole meters - never more
 * (ceil(a+b) <= ceil(a)+ceil(b) for any non-negative a, b), so this can
 * never increase what a customer pays.
 *
 * This is the CLIENT'S preview of a deduction the CRM computes
 * authoritatively and independently at every quote_save.php call
 * (shop_moskitiery_combined_perimeter_reapply_to_quote_input() - see its
 * own doc comment for why it derives the effective per-mb rate from what
 * was actually sent rather than a hardcoded duplicate of
 * MOSKITIERY_RAMKOWE_PRICE_PER_MB_PROMO). A real price correction, not a
 * marketing discount - subtracted from the item subtotal BEFORE SEZON20/
 * the rescue discount (owner-specified order), so both of those must
 * compute their own % off what's left net of this value, not the raw item
 * subtotal (see checkDiscountCode/the rescueAmount calcs in
 * app/koszyk/page.tsx, and the server-side mirror of this in
 * shop_discount_code_reapply_to_quote_input()/shop_rescue_discount_reapply_
 * to_quote_input() - real live bug 2026-09-11 fixed by netting this out of
 * their subtotal instead of merely excluding the position from it).
 *
 * Returns 0 for 0-1 items (nothing to combine) or when nothing was
 * actually saved (e.g. two frames that already fit their own whole meters
 * exactly). widthMm/heightMm intentionally not re-imported from
 * features/moskitiery-ramkowe/shared.ts here - koszyk/page.tsx already
 * inlines other per-product specifics (see cartItemFieldLabels()) rather
 * than importing from feature folders, so this mirrors that precedent. */
export function calcMoskitieryCombinedSavings(items: CartLineItem[]): number {
  const moskItems = items.filter((item) => item.productSlug === "moskitiery-ramkowe");
  // No length<2 gate here on purpose - a SINGLE line with qty>=2 identical
  // frames pools the same way (three 150x150mm frames in one line combine
  // to 2 billed meters, not 3) - the "was anything actually saved" check
  // below (groupedUnits >= standaloneUnits) already correctly returns 0 for
  // a genuine single unit, no separate early exit needed.
  if (moskItems.length === 0) return 0;

  let totalPerimeterMeters = 0;
  let standaloneUnits = 0;
  let standaloneAmount = 0;

  for (const item of moskItems) {
    if (!item.widthMm || !item.heightMm) continue;
    const perimeterMeters = (2 * (item.widthMm + item.heightMm)) / 1000;
    const billedMeters = Math.max(1, Math.ceil(perimeterMeters));
    totalPerimeterMeters += perimeterMeters * item.qty;
    standaloneUnits += billedMeters * item.qty;
    standaloneAmount += item.total;
  }

  if (standaloneUnits <= 0 || standaloneAmount <= 0) return 0;

  const groupedUnits = Math.max(1, Math.ceil(totalPerimeterMeters));
  if (groupedUnits >= standaloneUnits) return 0;

  const impliedPricePerMb = standaloneAmount / standaloneUnits;
  return Math.max(0, standaloneAmount - groupedUnits * impliedPricePerMb);
}

/** Zaokrąglenie do groszy dokładnie tak, jak robi to CRM (PHP 8.4 round()):
 * połówki w górę, liczone po najkrótszym zapisie dziesiętnym liczby. Ani
 * Math.round(x * 100) / 100, ani toFixed(2) tego nie dają - sprawdzone na
 * 29 501 kwotach z serwera (388 i 2 734 różnic o grosz; ta funkcja: 0).
 * Bez tego "Razem" w koszyku różniło się o grosz od kwoty zamówienia przy
 * rabacie 5% (137,50 zł × 5% = 6,875 zł: koszyk 103,13 zł, zamówienie
 * 103,12 zł) - a 5% daje połówkę grosza przy co drugiej kwocie. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const text = String(Math.abs(value));
  if (text.includes("e")) return Math.round(value * 100) / 100;
  const [intPart, fracRaw = ""] = text.split(".");
  const frac = (fracRaw + "000").slice(0, 3);
  let cents = Number(intPart) * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  return (value < 0 ? -cents : cents) / 100;
}

export function formatPln(value: number): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: "PLN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
