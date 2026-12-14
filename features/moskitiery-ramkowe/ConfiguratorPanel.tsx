"use client";
import { NumericDone, numericEntryKey } from "@/app/components/numeric-entry";

// The moskitiery-ramkowe configurator itself (color -> mesh -> dimensions ->
// price -> submit), extracted so it can be dropped in unchanged wherever a
// "1:1 with the product page" instance is needed - the homepage's own
// product panel, and the cart's "Edytuj pozycję" modal. Everything here is
// ported verbatim from the panel that used to live inline in app/page.tsx;
// only the state ownership and the post-submit step (now the caller's job
// via onSubmit) changed.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PromoSaveModal from "@/app/components/promo-save-modal";
import SaveShareWidget from "@/app/components/save-share-widget";
import { optimizeImageUrl } from "@/lib/image-optim";
import { CART_QTY_MAX } from "@/lib/cart";
import { applyPriceAdjustment, useProductPriceAdjustment } from "@/lib/price-adjustment";
import {
  buildRescuePosition,
  hasSeenRescueModal,
  isRescueDismissedForGood,
  markRescueDismissedForGood,
  markRescueModalShown,
} from "@/lib/rescue";
import { trackShopStep } from "@/lib/track-step";
import { clearConfiguratorState, reportConfiguratorState } from "@/lib/configurator-state";
import { ASSISTANT_APPLY_EVENT, takePendingAssistantApply, type AssistantApply } from "@/lib/assistant";
import {
  PROMO_ACTIVATED_EVENT,
  PROMO_CODE,
  QTY_PROMO,
  SEASONAL_PROMO_ENABLED,
  activatePromoCode,
  applyPromoToPrice,
  fetchPromoPreview,
  getPromoRemainingMs,
  isPromoActive,
  type PromoPreview,
} from "@/lib/promo";
import { ensurePromoQuoteCode, hasSavedPromoLink } from "@/lib/promo-save";
import { QtyPromoTiers } from "@/app/components/promo-countdown-banner";
import {
  ALLEGRO_MOSKITIERY_HARDWARE,
  MESH_OPTIONS,
  MIN_WORTHWHILE_LEFTOVER_SAVINGS_ZL,
  MOSKITIERY_MESH_LAYER_URL,
  MOSKITIERY_PROFILE_DEFAULT_LAYER_URL,
  MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM,
  MOSKITIERY_RAMKOWE_PRICE_ON_PROMO,
  MOSKITIERY_RAMKOWE_PRICE_PER_MB_PROMO,
  MOSKITIERY_RAMKOWE_PRICE_PER_MB_STANDARD,
  OVERSIZE_MAX_WIDTH_MM,
  OVERSIZE_SURCHARGE_THRESHOLD_MM,
  OVERSIZE_SURCHARGE_TIER_2_MAX_MM,
  OVERSIZE_TECHNICAL_LIMIT_MM,
  buildMoskLayerSurfaceStyle,
  hasAcceptedOversizeSurchargeThisSession,
  markOversizeSurchargeAcceptedThisSession,
  moskBilledMeters,
  moskLeftoverCapacity,
  moskOversizeSurchargeForDimension,
  moskPerimeterMeters,
  type ConfiguratorInitialValues,
  type ConfiguratorResult,
} from "./shared";

type ZoomPreview = { title: string; urls: string[]; index: number };

// cm/mm switch (P2, 2026-09-13): 10% of all sizes typed live were below
// 300 mm - people entering centimetres into a millimetre field (a
// "100 x 120" frame priced at 29,90 zł, then a return). The unit is per
// device; everything downstream (pricing, cart, CRM) stays in mm.
const DIMENSION_UNIT_STORAGE_KEY = "keika_dimension_unit_v1";
type DimensionUnit = "mm" | "cm";

function formatCm(mm: number): string {
  return (mm / 10).toLocaleString("pl-PL", { maximumFractionDigits: 1 });
}

export default function ConfiguratorPanel({
  initialValues,
  submitLabel,
  onSubmit,
  onZoom,
  onOpenInstructions,
  enableRescueModal,
  enableSaveShareBanner,
}: {
  initialValues?: ConfiguratorInitialValues;
  submitLabel: string;
  onSubmit: (result: ConfiguratorResult) => void;
  /** Omit to use a small built-in lightbox; pass this when the host page
   * already has its own shared zoom modal (the homepage does, for the
   * gallery tab too) to funnel clicks into that instead of stacking two. */
  onZoom?: (preview: ZoomPreview) => void;
  /** Opens the host page's own measurement-instructions popup (the homepage
   * already has one - see instructionModalIndex in app/page.tsx) from the
   * "podaj wymiary" step. Omit to hide the link entirely - the cart's
   * "Edytuj pozycję" modal has no such popup of its own to open, and
   * duplicating one there wasn't asked for. */
  onOpenInstructions?: () => void;
  /** Exit-intent modal built around the SEZON20 discount (activate it for a
   * visitor who never did, or remind one who did but never saved/shared the
   * link) - only the real product-page instance wants this; the cart's
   * "Edytuj pozycję" modal edits an item that's already in the cart, so
   * there's nothing to rescue there. Default off. */
  enableRescueModal?: boolean;
  /** Proactive "save or share this configuration" banner (see
   * app/components/save-share-widget.tsx) - separate from the exit-intent
   * modal above (voluntary, no discount of its own, can show every visit),
   * same default-off reasoning for the cart's edit modal. */
  enableSaveShareBanner?: boolean;
}) {
  // Korekta procentowa ceny produktu z CRM (lib/price-adjustment.ts).
  const priceAdjustmentPercent = useProductPriceAdjustment("moskitiery-ramkowe");
  const moskPricePerMbPromo = applyPriceAdjustment(MOSKITIERY_RAMKOWE_PRICE_PER_MB_PROMO, priceAdjustmentPercent);
  const moskPricePerMbStandard = applyPriceAdjustment(MOSKITIERY_RAMKOWE_PRICE_PER_MB_STANDARD, priceAdjustmentPercent);
  const hardwareOptions = ALLEGRO_MOSKITIERY_HARDWARE;

  const [selectedHardwareId, setSelectedHardwareId] = useState(initialValues?.hardwareId || "");
  const [stepOneChosen, setStepOneChosen] = useState(Boolean(initialValues?.hardwareId));
  const [stepOneCollapsed, setStepOneCollapsed] = useState(Boolean(initialValues?.hardwareId));
  const [stepTwoCollapsed, setStepTwoCollapsed] = useState(Boolean(initialValues?.meshId));
  const [selectedMeshId, setSelectedMeshId] = useState(initialValues?.meshId || "");
  const [dimensionWidth, setDimensionWidth] = useState(initialValues?.widthMm ? String(initialValues.widthMm) : "");
  const [dimensionHeight, setDimensionHeight] = useState(initialValues?.heightMm ? String(initialValues.heightMm) : "");
  const [dimensionQuantity, setDimensionQuantity] = useState(initialValues?.qty ? String(initialValues.qty) : "1");
  // The typed width/height strings are always in dimensionUnit; widthNum /
  // heightNum below are always mm.
  const [dimensionUnit, setDimensionUnit] = useState<DimensionUnit>("mm");
  // Bez przeliczania wpisanych liczb (właściciel, 2026-09-24): przełącznik
  // zmienia jednostkę pod tym, co już jest w polu - klient, który wpisał 55
  // myśląc o centymetrach, nie musi wpisywać niczego jeszcze raz.
  function switchDimensionUnit(next: DimensionUnit) {
    if (next === dimensionUnit) return;
    setDimensionUnit(next);
    try {
      window.localStorage.setItem(DIMENSION_UNIT_STORAGE_KEY, next);
    } catch {
      // localStorage niedostępny - jednostka po prostu nie zapamięta się między wizytami.
    }
    trackShopStep("dimension_unit", next, { product_slug: "moskitiery-ramkowe" });
  }
  useEffect(() => {
    let stored: DimensionUnit = "mm";
    try {
      stored = window.localStorage.getItem(DIMENSION_UNIT_STORAGE_KEY) === "cm" ? "cm" : "mm";
    } catch {
      // jak wyżej
    }
    if (stored === "cm") switchDimensionUnit("cm");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [isCalculatingPrice, setIsCalculatingPrice] = useState(false);
  const [surchargeModal, setSurchargeModal] = useState<{ amount: number } | null>(null);
  // Session-wide, not per exact width/height - see
  // hasAcceptedOversizeSurchargeThisSession()'s own comment in shared.ts.
  const [surchargeAccepted, setSurchargeAccepted] = useState(() => hasAcceptedOversizeSurchargeThisSession());
  const [internalZoomPreview, setInternalZoomPreview] = useState<ZoomPreview | null>(null);
  // "i" tooltip next to the leftover-savings banner - see its own render
  // site below for what it explains.
  const [leftoverInfoOpen, setLeftoverInfoOpen] = useState(false);

  const stepTwoRef = useRef<HTMLButtonElement | null>(null);
  const stepThreeRef = useRef<HTMLParagraphElement | null>(null);

  // Keeps the newly-opened step clear of the fixed .hero-header. Computed
  // and applied by hand (instead of scrollIntoView) because on mobile the
  // real scroll container is .hero-full, not the window/body - scrollIntoView
  // there interacted unpredictably with the still-settling accordion
  // fold/unfold layout shift happening in the same instant.
  const MOBILE_HEADER_CLEARANCE_PX = 96;
  function scrollStepIntoView(target: HTMLElement | null) {
    if (!target) return;

    // Desktop: .hero-product-config-panel is its own independent scrollbox
    // (overflow-y:auto, see its CSS) precisely so this never has to touch
    // .hero-full - the left description column shares only that outer
    // container with the panel, and .hero-full has real overflow on desktop
    // too (the stacked description/gallery/reviews flow), so scrolling it
    // here would drag that column's position along with the step reveal.
    // Detected via computed overflow-y rather than a width breakpoint so
    // this tracks the actual CSS decision - mobile's override resets it
    // back to visible (see that selector's mobile media query), which is
    // how this correctly falls through to the .hero-full path below there.
    const panel = target.closest(".hero-product-config-panel") as HTMLElement | null;
    if (panel && getComputedStyle(panel).overflowY === "auto") {
      if (panel.scrollHeight > panel.clientHeight) {
        const panelRect = panel.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const targetCenter = targetRect.top - panelRect.top + targetRect.height / 2;
        const delta = targetCenter - panel.clientHeight / 2;
        const nextTop = Math.max(0, Math.min(panel.scrollTop + delta, panel.scrollHeight - panel.clientHeight));
        panel.scrollTo({ top: nextTop, behavior: "smooth" });
      }
      // Nothing to scroll inside the panel: the step is already as visible
      // as it can be within it, so there's nothing more to do - critically,
      // never fall through to .hero-full here even though it does have
      // scrollable room, or the left column moves again.
      return;
    }

    const container = target.closest(".hero-full") as HTMLElement | null;
    if (!container || container.scrollHeight <= container.clientHeight) {
      // Nothing to scroll at all: fall back to the plain browser API.
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const delta = targetRect.top - containerRect.top - MOBILE_HEADER_CLEARANCE_PX;
    const nextTop = Math.max(0, Math.min(container.scrollTop + delta, container.scrollHeight - container.clientHeight));
    container.scrollTo({ top: nextTop, behavior: "smooth" });
  }

  function openZoom(preview: ZoomPreview) {
    trackShopStep("gallery_zoom_open", preview?.title || "moskitiery-ramkowe", { image_index: preview?.index ?? 0 });
    if (onZoom) onZoom(preview);
    else setInternalZoomPreview(preview);
  }

  const selectedHardwareOption = useMemo(
    () => hardwareOptions.find((option) => option.id === selectedHardwareId) || hardwareOptions[0] || null,
    [hardwareOptions, selectedHardwareId],
  );
  const selectedMesh = useMemo(
    () => MESH_OPTIONS.find((option) => option.id === selectedMeshId) || null,
    [selectedMeshId],
  );
  const meshChosen = Boolean(selectedMeshId);
  const toMm = (raw: string) => {
    const n = Number(String(raw).replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return dimensionUnit === "cm" ? Math.round(n * 10) : Math.round(n);
  };
  const widthNum = toMm(dimensionWidth);
  const heightNum = toMm(dimensionHeight);
  const quantityNum = Math.min(CART_QTY_MAX, Math.max(1, Math.round(Number(dimensionQuantity) || 1)));
  // Below MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM isn't a manufacturable frame -
  // flagged separately from "not filled in yet" so there's a clear inline
  // reason once the customer has actually typed something too small.
  const widthBelowMinimum = widthNum > 0 && widthNum < MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM;
  const heightBelowMinimum = heightNum > 0 && heightNum < MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM;
  const belowMinimumDimension = widthBelowMinimum || heightBelowMinimum;
  const hasValidDimensions =
    widthNum >= MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM && heightNum >= MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM;
  const perimeterMeters = hasValidDimensions ? moskPerimeterMeters(widthNum, heightNum) : null;
  const billedMeters = perimeterMeters !== null ? moskBilledMeters(perimeterMeters) : null;
  const dimensionUnitPrice = billedMeters !== null ? billedMeters * moskPricePerMbPromo : null;
  const dimensionTotalPrice = dimensionUnitPrice !== null ? dimensionUnitPrice * quantityNum : null;

  // Exit-intent modal - a visitor about to leave gets one chance (per
  // browser, ever) to keep the SEZON20 discount instead of losing it. No
  // longer a standalone +5% "rabat za zapisanie" independent of SEZON20 -
  // that stacked on top of a customer's real promo state regardless of it,
  // which is exactly what we're moving away from now that SEZON20 carries
  // its own real 24h deadline (see lib/promo.ts): the exit-intent is now
  // entirely about *that* deadline, three cases, never more than one modal:
  //   1. SEZON20 active AND already saved/shared (hasSavedPromoLink()) -
  //      nothing left to remind them about, stays silent.
  //   2. SEZON20 active but never saved - "zaraz stracisz rabat" with the
  //      real remaining time (PromoSaveModal variant="reminder", unchanged
  //      from before).
  //   3. SEZON20 never activated at all - activate it for them right here,
  //      then show PromoSaveModal variant="activated" ("włączyliśmy je za
  //      Ciebie"), with a "Zostań na stronie" way out for someone who isn't
  //      ready to save/share but still keeps the just-activated discount.
  // Desktop (mouseleave/blur below) and mobile (back-button/25s-timeout)
  // triggers are now both gated on enableRescueModal alone - unlike the old
  // +5% path, none of the three cases above need a real in-progress
  // configuration to make sense.
  const [promoExitModalOpen, setPromoExitModalOpen] = useState(false);
  const [promoExitAutoActivated, setPromoExitAutoActivated] = useState(false);
  const [promoExitQuoteCode, setPromoExitQuoteCode] = useState("");
  const [promoExitRemainingMs, setPromoExitRemainingMs] = useState(0);

  function openRescueModalOnce() {
    // Audit 2026-09-13: only ever for a visitor who actually has something
    // to come back to (a configured size) - a reader who hasn't touched the
    // configurator has nothing to "rescue", and interrupting them was the
    // single most-complained-about part of the page.
    if (!hasValidDimensions) return;
    if (hasSeenRescueModal() || isRescueDismissedForGood()) return;
    // Modal wyjścia jest zbudowany wokół kodu SEZON20 („włączyliśmy rabat",
    // odliczanie, zapis linku) - bez promocji z kodem nie ma czego ratować.
    if (!SEASONAL_PROMO_ENABLED) return;

    const wasPromoActive = isPromoActive();
    if (wasPromoActive && hasSavedPromoLink()) {
      // Case 1: already has the discount and already saved/shared it.
      markRescueModalShown();
      return;
    }

    markRescueModalShown();
    if (!wasPromoActive) {
      // Case 3: turn it on for them now - the modal below frames this as
      // "we did it for you" instead of "you're about to lose it".
      activatePromoCode();
    }
    setPromoExitAutoActivated(!wasPromoActive);
    // Snapshot at the moment the exit-intent fires - this modal is a brief
    // interstitial, doesn't need to keep ticking live like the banner's own.
    setPromoExitRemainingMs(getPromoRemainingMs());
    void ensurePromoQuoteCode("moskitiery-ramkowe").then((state) => {
      if (state?.quoteCode) setPromoExitQuoteCode(state.quoteCode);
    });
    setPromoExitModalOpen(true);
  }

  function closePromoExitModal() {
    markRescueDismissedForGood();
    setPromoExitModalOpen(false);
  }

  // Desktop: cursor leaving toward the browser chrome (tabs/back/close
  // button), or the window simply losing focus (alt-tab, clicking the
  // taskbar, closing via the OS). `mouseleave` on <html> (not `mouseout` +
  // a clientY<=0 check on document, which this used to be) fires exactly
  // once when the pointer genuinely leaves the page - no dependency on
  // catching one specific bubbled event at one specific pixel, which real
  // browsers don't guarantee (fast mouse movement can skip straight from a
  // positive Y to "outside" without ever firing an event exactly at the
  // boundary - a real, documented limitation of the naive clientY check,
  // confirmed live: a real mouse-to-the-X-button close never triggered it,
  // even though a synthetic dispatchEvent test of the same code did).
  // `blur` is a second, independent signal for everything mouseleave can't
  // see (closing via taskbar/Alt+F4, switching windows without the cursor
  // visibly leaving first).
  // Audit 2026-09-13: mouseleave only. The window "blur" trigger fired on
  // every tab switch, address-bar click and OS notification - a random
  // interruption, not an exit intent - and is gone.
  useEffect(() => {
    if (!enableRescueModal || !hasValidDimensions) return;
    function handleLeaveSignal() {
      openRescueModalOnce();
    }
    document.documentElement.addEventListener("mouseleave", handleLeaveSignal);
    return () => {
      document.documentElement.removeEventListener("mouseleave", handleLeaveSignal);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enableRescueModal, hasValidDimensions]);

  // Removed 2026-09-13 (audit): the mobile back-button intercept (a dummy
  // history.pushState entry so the first "wstecz" opened the modal instead
  // of leaving) and the 25 s inactivity timer. The first is a dark pattern
  // Chrome's history-manipulation intervention already works around; the
  // second fired at a random moment for anyone simply reading the page -
  // live data showed both stacked on top of the first-visit modal, and zero
  // saved links came out of any of it. Desktop exit-intent (above) is the
  // only trigger left, and only for a configured size.

  // Seasonal SEZON20 banner near the price - real discount math still comes
  // from the code, not a hardcoded "20%" here (see lib/promo.ts). Activating
  // it anywhere on the page (this panel's own banner, or the top-of-page
  // one in app/page.tsx) shows up here instantly via PROMO_ACTIVATED_EVENT,
  // not just after a remount - the two are separately-mounted siblings with
  // no parent/child relationship to pass state through otherwise. Once
  // activated, it's remembered (localStorage) so it's already applied by
  // the time the customer reaches checkout - koszyk/page.tsx reads the same
  // key on mount.
  const [promoPreview, setPromoPreview] = useState<PromoPreview | null>(null);
  const [promoActive, setPromoActive] = useState(false);

  useEffect(() => {
    setPromoActive(isPromoActive());
    const handleActivated = () => setPromoActive(isPromoActive());
    window.addEventListener(PROMO_ACTIVATED_EVENT, handleActivated);
    return () => window.removeEventListener(PROMO_ACTIVATED_EVENT, handleActivated);
  }, []);

  useEffect(() => {
    if (dimensionTotalPrice === null || dimensionTotalPrice <= 0) {
      setPromoPreview(null);
      return;
    }
    let cancelled = false;
    fetchPromoPreview(dimensionTotalPrice).then((preview) => {
      if (!cancelled) setPromoPreview(preview);
    });
    return () => {
      cancelled = true;
    };
  }, [dimensionTotalPrice]);

  function activatePromo() {
    if (!promoPreview) return;
    setPromoActive(true);
    activatePromoCode();
    trackShopStep("promo_code_activated", PROMO_CODE, { amount: promoPreview.amount });
  }

  const promoDiscountedTotal =
    promoActive && dimensionTotalPrice !== null ? applyPromoToPrice(dimensionTotalPrice, promoPreview) : null;

  // "Zapas" upsell nudge - same mechanism as the Allegro configurator's own
  // savings messaging (see moskLeftoverCapacity()'s doc comment). Uses
  // whatever per-mb rate is actually in effect right now (SEZON20-adjusted
  // when active) so the zł figure shown matches what a second item would
  // really cost. Gated on MIN_WORTHWHILE_LEFTOVER_SAVINGS_ZL, not "does a
  // whole extra frame fit" - owner's call 2026-09-08: billing is per
  // started meter regardless of size (a 501 cm perimeter still bills 6 m),
  // so even a partial leftover genuinely reduces what a second, smaller
  // frame would cost - the only real question is whether the zł figure is
  // big enough to be worth mentioning.
  const effectivePricePerMb =
    promoActive && promoPreview
      ? applyPromoToPrice(moskPricePerMbPromo, promoPreview) ?? moskPricePerMbPromo
      : moskPricePerMbPromo;
  const leftoverCapacity =
    perimeterMeters !== null && billedMeters !== null
      ? moskLeftoverCapacity(perimeterMeters, billedMeters, effectivePricePerMb)
      : null;
  const showLeftoverHint =
    leftoverCapacity !== null && leftoverCapacity.leftoverValue >= MIN_WORTHWHILE_LEFTOVER_SAVINGS_ZL;

  useEffect(() => {
    if (!hasValidDimensions) {
      setIsCalculatingPrice(false);
      return;
    }
    setIsCalculatingPrice(true);
    // 700 -> 150 ms (audit 2026-09-13): the price is computed synchronously,
    // this only exists so the number visibly "settles" - on mobile the old
    // 0,7 s read as the page being slow, not as a calculation.
    const timer = window.setTimeout(() => setIsCalculatingPrice(false), 150);
    return () => window.clearTimeout(timer);
  }, [hasValidDimensions, widthNum, heightNum, quantityNum]);

  const bothDimensionsOverTechnicalLimit =
    widthNum > OVERSIZE_TECHNICAL_LIMIT_MM && heightNum > OVERSIZE_TECHNICAL_LIMIT_MM;
  // Width's own hard ceiling (250 cm, same as height's - see
  // OVERSIZE_SURCHARGE_TIER_2_MAX_MM's doc comment in shared.ts) - checked
  // independently of height's since moskOversizeSurchargeForDimension()
  // below only ever sees Math.max(width, height) and can't tell which one
  // hit the wall.
  const widthOverAbsoluteMax = widthNum > OVERSIZE_MAX_WIDTH_MM;
  const requiredSurchargeForCurrentDims = hasValidDimensions
    ? moskOversizeSurchargeForDimension(Math.max(widthNum, heightNum))
    : 0;
  const surchargeSatisfied = requiredSurchargeForCurrentDims <= 0 || surchargeAccepted;
  const dimensionsBlocked =
    bothDimensionsOverTechnicalLimit || widthOverAbsoluteMax || requiredSurchargeForCurrentDims < 0 || !surchargeSatisfied;
  const activeSurchargeAmount = surchargeSatisfied && requiredSurchargeForCurrentDims > 0 ? requiredSurchargeForCurrentDims : 0;

  // Zmiana ilości (poza pierwszym renderem) - do logu ruchu.
  const quantityTrackedRef = useRef(quantityNum);
  useEffect(() => {
    if (quantityTrackedRef.current === quantityNum) return;
    quantityTrackedRef.current = quantityNum;
    trackShopStep("set_quantity", "moskitiery-ramkowe", { qty: quantityNum });
  }, [quantityNum]);

  // Stan formularza dla analityki "na czym stanął" (lib/configurator-state).
  useEffect(() => {
    const done: string[] = [];
    const missing: string[] = [];
    (selectedHardwareId ? done : missing).push("kolor profili");
    (selectedMeshId ? done : missing).push("kolor siatki");
    (hasValidDimensions ? done : missing).push("wymiary");
    const hasDims = widthNum > 0 || heightNum > 0;
    const blockedReason = bothDimensionsOverTechnicalLimit
      ? "wymiary ponad limit techniczny"
      : widthOverAbsoluteMax
        ? "szerokość ponad maksimum"
        : requiredSurchargeForCurrentDims < 0
          ? "wymiar nieobsługiwany"
          : !surchargeSatisfied
            ? "dopłata za rozmiar niezaakceptowana"
            : hasDims && !hasValidDimensions
              ? "wymiary niepełne lub poza zakresem"
              : "";
    reportConfiguratorState({
      product: "moskitiery-ramkowe",
      done,
      missing,
      blocked_reason: blockedReason,
      cta_enabled: !(isCalculatingPrice || dimensionTotalPrice === null || dimensionsBlocked),
      price: dimensionTotalPrice,
      positions: 0,
      qty: quantityNum,
      width_mm: widthNum,
      height_mm: heightNum,
      unit: dimensionUnit,
      product_label: "Moskitiera ramkowa",
      hardware_label: selectedHardwareOption?.label || "",
      fabric_label: selectedMesh?.label || "",
      display_price: dimensionTotalPrice,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedHardwareId, selectedMeshId, hasValidDimensions, widthNum, heightNum, bothDimensionsOverTechnicalLimit, widthOverAbsoluteMax, requiredSurchargeForCurrentDims, surchargeSatisfied, isCalculatingPrice, dimensionTotalPrice, dimensionsBlocked, quantityNum, dimensionUnit]);
  useEffect(() => () => clearConfiguratorState("moskitiery-ramkowe"), []);

  // „Ustaw w konfiguratorze” z czatu (karta podsumowania, 26.10.2026): kolor profili, siatka i wymiar
  // z rozmowy, a chmurka pokazuje, co klient musi jeszcze wybrać sam. Tylko egzemplarz na stronie
  // produktu (enableRescueModal) - okno „Edytuj pozycję” w koszyku nie przejmuje ustawień z czatu.
  const [assistantGuide, setAssistantGuide] = useState(false);
  const guideStep: "hardware" | "mesh" | "" = !assistantGuide ? "" : !selectedHardwareId ? "hardware" : !selectedMeshId ? "mesh" : "";
  useEffect(() => {
    if (assistantGuide && guideStep === "") setAssistantGuide(false);
  }, [assistantGuide, guideStep]);
  const guideBubble = (step: "hardware" | "mesh") =>
    guideStep === step ? (
      <div className="plisy-assistant-guide mosk-assistant-guide" role="status">
        {step === "hardware" ? "Zostało wybrać kolor profili" : "Zostało wybrać kolor siatki"}
      </div>
    ) : null;
  const applyFromAssistant = (apply: AssistantApply) => {
    if (apply.hardwareId && hardwareOptions.some((option) => option.id === apply.hardwareId)) {
      trackShopStep("select_hardware_color", apply.hardwareId, { option_id: apply.hardwareId, source: "assistant" });
      setSelectedHardwareId(apply.hardwareId);
      setStepOneChosen(true);
      setStepOneCollapsed(true);
    }
    if (apply.meshId && MESH_OPTIONS.some((option) => option.id === apply.meshId)) {
      trackShopStep("select_mesh_color", apply.meshId, { option_id: apply.meshId, source: "assistant" });
      setSelectedMeshId(apply.meshId);
      setStepTwoCollapsed(true);
    }
    if (apply.widthMm && apply.heightMm) {
      const asInput = (mm: number) => (dimensionUnit === "cm" ? String(Math.round(mm) / 10).replace(".", ",") : String(Math.round(mm)));
      setDimensionWidth(asInput(apply.widthMm));
      setDimensionHeight(asInput(apply.heightMm));
      setDimensionQuantity(String(Math.max(1, apply.qty || 1)));
      trackShopStep("assistant_fill_dimensions", `${apply.widthMm}x${apply.heightMm}`, { product_slug: "moskitiery-ramkowe", source: "assistant" });
      // Bok ponad próg dłużycowy: to samo okno dopłaty co po wpisaniu wymiaru ręcznie.
      const required = moskOversizeSurchargeForDimension(Math.max(apply.widthMm, apply.heightMm));
      if (required > 0 && !surchargeAccepted) setSurchargeModal({ amount: required });
    }
    if (apply.measureGuide && onOpenInstructions) onOpenInstructions();
    if (apply.guide) {
      setAssistantGuide(true);
      window.setTimeout(() => {
        const bubble = [...document.querySelectorAll<HTMLElement>(".mosk-assistant-guide")].find((el) => el.offsetParent !== null);
        if (!bubble) return;
        // Panel konfiguratora poza ekranem (układ jednokolumnowy: panel pod opisem) - najpierw przewijamy
        // do niego stronę, potem scrollStepIntoView ustawia chmurkę w samym panelu.
        const panel = bubble.closest(".hero-product-config-panel") as HTMLElement | null;
        const panelRect = panel?.getBoundingClientRect();
        if (panel && panelRect && (panelRect.top > window.innerHeight - 120 || panelRect.bottom < 0)) {
          const full = panel.closest(".hero-full") as HTMLElement | null;
          if (full && full.scrollHeight > full.clientHeight) {
            // Bez „smooth”: płynne przewijanie .hero-full potrafi nie ruszyć w ogóle (sprawdzone 26.10).
            full.scrollTo({ top: full.scrollTop + panelRect.top - full.getBoundingClientRect().top - 110 });
          } else {
            window.scrollTo({ top: window.scrollY + panelRect.top - 110 });
          }
        }
        scrollStepIntoView(bubble);
      }, 450);
    }
  };
  const applyFromAssistantRef = useRef(applyFromAssistant);
  applyFromAssistantRef.current = applyFromAssistant;
  useEffect(() => {
    if (!enableRescueModal) return;
    const onApply = (event: Event) => {
      const apply = (event as CustomEvent<AssistantApply>).detail || {};
      if (apply.product && apply.product !== "moskitiery-ramkowe") return;
      applyFromAssistantRef.current(apply);
    };
    window.addEventListener(ASSISTANT_APPLY_EVENT, onApply);
    const pending = takePendingAssistantApply("moskitiery-ramkowe");
    if (pending) window.setTimeout(() => applyFromAssistantRef.current(pending), 300);
    return () => window.removeEventListener(ASSISTANT_APPLY_EVENT, onApply);
  }, [enableRescueModal]);

  function handleDimensionBlur() {
    if (!hasValidDimensions) return;
    trackShopStep("enter_dimensions", "moskitiery-ramkowe", {
      width_mm: widthNum,
      height_mm: heightNum,
      qty: quantityNum,
      unit: dimensionUnit,
    });
    if (widthNum > OVERSIZE_TECHNICAL_LIMIT_MM && heightNum > OVERSIZE_TECHNICAL_LIMIT_MM) {
      trackShopStep("dimensions_over_limit", "moskitiery-ramkowe", { width_mm: widthNum, height_mm: heightNum });
      return; // shown inline near the inputs, nothing to revert here
    }
    const maxDim = Math.max(widthNum, heightNum);
    const required = moskOversizeSurchargeForDimension(maxDim);
    if (required <= 0 || required < 0 || surchargeAccepted) {
      // required<0 -> the inline "za duży wymiar" message handles it;
      // already accepted this session -> silently qualifies, per the
      // modal's own "dotyczy całego zamówienia" promise.
      return;
    }
    // Force the on-screen keyboard closed before the modal renders. Left
    // alone, focus after a blur here often lands on the very next field in
    // the same grid ("Ilość" - still a text input), so the keyboard stayed
    // up and the modal read as popping up "underneath" it (user feedback
    // 2026-09-09).
    (document.activeElement as HTMLElement | null)?.blur();
    setSurchargeModal({ amount: required });
  }

  function handleAcceptSurcharge() {
    if (!surchargeModal) return;
    trackShopStep("surcharge_accepted", "moskitiery-ramkowe", { amount: surchargeModal.amount, width_mm: widthNum, height_mm: heightNum });
    setSurchargeAccepted(true);
    markOversizeSurchargeAcceptedThisSession();
    setSurchargeModal(null);
  }

  function handleDeclineSurcharge() {
    // A real "co ich zniechęca" moment - shown a price they weren't
    // expecting, they backed out of the oversized dimensions instead of
    // paying the surcharge.
    trackShopStep("surcharge_declined", "moskitiery-ramkowe", { amount: surchargeModal?.amount ?? 0, width_mm: widthNum, height_mm: heightNum });
    if (widthNum > OVERSIZE_SURCHARGE_THRESHOLD_MM) setDimensionWidth("");
    if (heightNum > OVERSIZE_SURCHARGE_THRESHOLD_MM) setDimensionHeight("");
    setSurchargeModal(null);
  }

  // Bezpiecznik (2026-10-15, 251/10/2026 i 3 wcześniejsze): wymiary z
  // szybkiej wyceny pokazują cenę i "Dodaj do koszyka" zanim klient
  // wybierze siatkę - kilka osób dodało moskitierę bez koloru siatki i tak
  // poszła na produkcję. Bez kompletu kolorów nie dodajemy - otwieramy
  // brakujący krok i mówimy, czego brakuje.
  const [missingChoice, setMissingChoice] = useState<"" | "hardware" | "mesh">("");
  useEffect(() => {
    if (missingChoice === "mesh" && selectedMeshId) setMissingChoice("");
    if (missingChoice === "hardware" && selectedHardwareId) setMissingChoice("");
  }, [missingChoice, selectedMeshId, selectedHardwareId]);
  function handleSubmit() {
    if (dimensionUnitPrice === null || dimensionTotalPrice === null) return;
    if (dimensionsBlocked) return;
    if (!selectedHardwareOption || !selectedMesh) {
      const missing = !selectedHardwareOption ? "hardware" : "mesh";
      setMissingChoice(missing);
      trackShopStep("add_to_cart_blocked", missing === "mesh" ? "brak koloru siatki" : "brak koloru profilu", { product: "moskitiery-ramkowe" });
      if (missing === "mesh") {
        setStepTwoCollapsed(false);
        window.setTimeout(() => scrollStepIntoView(stepTwoRef.current), 60);
      } else {
        setStepOneCollapsed(false);
      }
      return;
    }
    onSubmit({
      hardwareId: selectedHardwareOption?.id || "",
      hardwareLabel: selectedHardwareOption?.label || "",
      hardwareImageUrl: selectedHardwareOption?.imageUrl || "",
      meshId: selectedMesh?.id || "",
      meshLabel: selectedMesh?.label || "",
      widthMm: widthNum,
      heightMm: heightNum,
      qty: quantityNum,
      unitPrice: dimensionUnitPrice,
      totalPrice: dimensionTotalPrice,
      oversizeSurchargeAmount: activeSurchargeAmount,
    });
  }

  return (
    <>
      <header>
        <strong>Wyceń swoją moskitierę</strong>
      </header>
      {guideBubble("hardware")}
      <section className={`hero-product-step-accordion ${stepOneCollapsed ? "is-collapsed" : ""}`}>
        <button
          type="button"
          className="hero-product-step-head"
          onClick={() => {
            trackShopStep("configurator_step_toggle", "hardware_color", { collapsed_after: !stepOneCollapsed });
            setStepOneCollapsed((prev) => !prev);
          }}
          aria-expanded={stepOneCollapsed ? "false" : "true"}
        >
          <span className="hero-product-config-step-title">
            <span className="hero-product-step-check" aria-hidden="true">✓</span>
            Kolor profilu
          </span>
          <span className="hero-product-step-head-meta">
            {selectedHardwareOption && stepOneCollapsed ? (
              <span
                className="hero-product-step-head-swatch"
                style={{ backgroundImage: `url(${optimizeImageUrl(selectedHardwareOption.imageUrl, 64)})` }}
                aria-hidden="true"
              />
            ) : null}
            {selectedHardwareOption ? <strong>{selectedHardwareOption.label}</strong> : null}
            {stepOneCollapsed ? (
              <span className="hero-product-step-head-change">Zmień</span>
            ) : (
              <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
            )}
          </span>
        </button>
        <div className="hero-product-step-body">
          <div className="hardware-grid hardware-grid--visual hero-product-hardware-grid">
            {hardwareOptions.map((option, index) => {
              const isActive = option.id === selectedHardwareId;
              const isLastSolo = hardwareOptions.length % 3 === 1 && index === hardwareOptions.length - 1;
              return (
                <div
                  key={option.id}
                  className={`hardware-card ${isActive ? "is-active" : ""} ${isLastSolo ? "is-last-solo" : ""}`}
                >
                  <button
                    type="button"
                    className="hardware-card-main"
                    onClick={() => {
                      trackShopStep("select_hardware_color", option.label, { option_id: option.id });
                      setSelectedHardwareId(option.id);
                      setStepOneCollapsed(true);
                      if (!stepOneChosen) {
                        setStepOneChosen(true);
                      }
                      // Wait for the accordion's own 340ms fold animation to
                      // finish before scrolling, so the two motions don't
                      // fight each other.
                      window.setTimeout(() => {
                        scrollStepIntoView(stepTwoRef.current);
                      }, 380);
                    }}
                  >
                    <span className="hardware-card-image" style={{ backgroundImage: `url(${optimizeImageUrl(option.imageUrl, 220)})` }} />
                    {isActive ? <span className="hardware-selected-badge" aria-hidden="true">✓</span> : null}
                    <span className="hardware-card-footer">
                      <span className="hardware-dot" style={{ background: option.color }} />
                      <strong>{option.label}</strong>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="config-option-zoom"
                    aria-label={`Powiększ: ${option.label}`}
                    onClick={() =>
                      openZoom({
                        title: option.label,
                        urls: option.galleryUrls?.length ? option.galleryUrls : [option.imageUrl],
                        index: 0,
                      })
                    }
                  >
                    🔍
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      {stepOneChosen ? (
        <>
          {guideBubble("mesh")}
          <section className={`hero-product-step-accordion ${stepTwoCollapsed ? "is-collapsed" : ""}`}>
            <button
              type="button"
              ref={stepTwoRef}
              className="hero-product-step-head"
              onClick={() => {
                trackShopStep("configurator_step_toggle", "mesh_color", { collapsed_after: !stepTwoCollapsed });
                setStepTwoCollapsed((prev) => !prev);
              }}
              aria-expanded={stepTwoCollapsed ? "false" : "true"}
            >
              <span className="hero-product-config-step-title hero-product-config-step-title--muted">
                <span className={`hero-product-step-check ${meshChosen ? "" : "is-muted"}`} aria-hidden="true">
                  {meshChosen ? "✓" : "2"}
                </span>
                Kolor siatki
              </span>
              <span className="hero-product-step-head-meta">
                {selectedMesh && stepTwoCollapsed ? (
                  selectedMesh.imageUrl ? (
                    <span
                      className="hero-product-step-head-swatch"
                      style={{ backgroundImage: `url(${optimizeImageUrl(selectedMesh.imageUrl, 64)})` }}
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="hero-product-step-head-swatch is-color-only"
                      style={{ background: selectedMesh.color }}
                      aria-hidden="true"
                    />
                  )
                ) : null}
                {selectedMesh ? <strong>{selectedMesh.label}</strong> : null}
                {stepTwoCollapsed ? (
                  <span className="hero-product-step-head-change">Zmień</span>
                ) : (
                  <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
                )}
              </span>
            </button>
            <div className="hero-product-step-body">
              <div className="hero-product-mesh-grid hero-product-mesh-grid--visual">
                {MESH_OPTIONS.map((option) => {
                  const isActive = option.id === selectedMeshId;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      className={`hero-product-mesh-option hero-product-mesh-option--visual ${isActive ? "is-active" : ""}`}
                      onClick={() => {
                        trackShopStep("select_mesh_color", option.label, { option_id: option.id });
                        setSelectedMeshId(option.id);
                        setStepTwoCollapsed(true);
                        window.setTimeout(() => {
                          scrollStepIntoView(stepThreeRef.current);
                        }, 380);
                      }}
                    >
                      {option.imageUrl ? (
                        <span
                          className="hero-product-mesh-option-image"
                          style={{ backgroundImage: `url(${optimizeImageUrl(option.imageUrl, 160)})` }}
                        />
                      ) : (
                        <span className="hardware-dot" style={{ background: option.color }} />
                      )}
                      <strong>{option.label}</strong>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
          {meshChosen ? (
            <>
              <p ref={stepThreeRef} className="hero-product-config-step-title hero-product-config-step-title--muted">
                <span className={`hero-product-step-check ${hasValidDimensions ? "" : "is-muted"}`} aria-hidden="true">
                  {hasValidDimensions ? "✓" : "3"}
                </span>
                Wymiary i ilość
              </p>
              <div className="hero-product-unit-toggle" role="group" aria-label="Jednostka wymiarów">
                <span>Podaję w:</span>
                <button
                  type="button"
                  className={dimensionUnit === "mm" ? "is-active" : ""}
                  aria-pressed={dimensionUnit === "mm"}
                  onClick={() => switchDimensionUnit("mm")}
                >
                  mm
                </button>
                <button
                  type="button"
                  className={dimensionUnit === "cm" ? "is-active" : ""}
                  aria-pressed={dimensionUnit === "cm"}
                  onClick={() => switchDimensionUnit("cm")}
                >
                  cm
                </button>
              </div>
              {onOpenInstructions ? (
                <button
                  type="button"
                  className="hero-product-dimensions-help-cta"
                  onClick={(event) => {
                    event.preventDefault();
                    trackShopStep("open_modal", "measurement_instructions", { product_slug: "moskitiery-ramkowe" });
                    onOpenInstructions();
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z" stroke="currentColor" strokeWidth="2" />
                    <path d="M12 17v-5M12 8h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                  <span>
                    <strong>Nie wiesz jak zmierzyć?</strong>
                    Zobacz krótką instrukcję — i poproś nas o pomoc, jeśli okno jest nietypowe
                  </span>
                  <span className="hero-product-dimensions-help-cta-arrow" aria-hidden="true">›</span>
                </button>
              ) : null}
              <div className="hero-product-dimensions-grid" data-numeric-entry="">
                <label>
                  Szerokość ({dimensionUnit})
                  <input data-numeric-field="" enterKeyHint="next" onKeyDown={numericEntryKey}
                    type="text" data-dim-input="" autoComplete="off"
                    inputMode={dimensionUnit === "cm" ? "decimal" : "numeric"}
                    step={dimensionUnit === "cm" ? 0.1 : 1}
                    min={dimensionUnit === "cm" ? MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM / 10 : MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM}
                    max={dimensionUnit === "cm" ? OVERSIZE_MAX_WIDTH_MM / 10 : OVERSIZE_MAX_WIDTH_MM}
                    placeholder={dimensionUnit === "cm" ? "np. 100" : "np. 1000"}
                    value={dimensionWidth}
                    onChange={(event) => setDimensionWidth(event.target.value)}
                    onBlur={handleDimensionBlur}
                  />
                </label>
                <label>
                  Wysokość ({dimensionUnit})
                  <input data-numeric-field="" enterKeyHint="next" onKeyDown={numericEntryKey}
                    type="text" data-dim-input="" autoComplete="off"
                    inputMode={dimensionUnit === "cm" ? "decimal" : "numeric"}
                    step={dimensionUnit === "cm" ? 0.1 : 1}
                    min={dimensionUnit === "cm" ? MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM / 10 : MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM}
                    max={dimensionUnit === "cm" ? OVERSIZE_SURCHARGE_TIER_2_MAX_MM / 10 : OVERSIZE_SURCHARGE_TIER_2_MAX_MM}
                    placeholder={dimensionUnit === "cm" ? "np. 120" : "np. 1200"}
                    value={dimensionHeight}
                    onChange={(event) => setDimensionHeight(event.target.value)}
                    onBlur={handleDimensionBlur}
                  />
                </label>
                <label>
                  Ilość
                  <input data-numeric-field="" enterKeyHint="done" onKeyDown={numericEntryKey}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={CART_QTY_MAX}
                    value={dimensionQuantity}
                    onChange={(event) => setDimensionQuantity(event.target.value)}
                  />
                </label>
              <NumericDone />

              </div>
              {hasValidDimensions ? (
                <p className="hero-product-dimensions-echo">
                  {dimensionUnit === "mm"
                    ? `= ${formatCm(widthNum)} × ${formatCm(heightNum)} cm`
                    : `= ${widthNum} × ${heightNum} mm`}{" "}
                  <span>(szerokość × wysokość)</span>
                </p>
              ) : null}
              {belowMinimumDimension ? (
                <p className="hero-product-dimensions-error">
                  Minimalny wymiar to {MOSKITIERY_RAMKOWE_MIN_DIMENSION_MM} mm (15 cm) na każdym boku.
                </p>
              ) : bothDimensionsOverTechnicalLimit ? (
                <p className="hero-product-dimensions-error">
                  Ten rozmiar przekracza możliwości techniczne produkcji - szerokość i wysokość nie mogą jednocześnie
                  przekraczać 160 cm. Zmniejsz jeden z wymiarów.
                </p>
              ) : widthOverAbsoluteMax ? (
                <p className="hero-product-dimensions-error">Maksymalna obsługiwana szerokość to 250 cm.</p>
              ) : requiredSurchargeForCurrentDims < 0 ? (
                <p className="hero-product-dimensions-error">Maksymalna obsługiwana wysokość to 250 cm.</p>
              ) : activeSurchargeAmount > 0 ? (
                <p className="hero-product-dimensions-surcharge-note">
                  Ten rozmiar wiąże się z jednorazową dopłatą{" "}
                  {activeSurchargeAmount.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
                  zł za przesyłkę dłużycową (zaakceptowano).
                </p>
              ) : null}
            </>
          ) : null}
          {hasValidDimensions ? (
            <div className="hero-product-mini-summary is-revealed">
              <h3>Moskitiera okienna</h3>
              <div className="hero-product-mini-summary-body">
                <div
                  className="mosk-preview-stage"
                  role="img"
                  aria-label={`Podgląd: profil ${selectedHardwareOption?.label || "--"}, siatka ${selectedMesh?.label || "--"}`}
                >
                  {/* Per the CRM admin panel (allegro_configurator.js /
                      .alcfg-layer-preview*): every step has ONE shared PNG
                      layer, tinted per-option by accent_color, rendered as a
                      masked gradient "surface" plus a second, unmasked,
                      low-opacity, multiply-blended "overlay" pass of the same
                      PNG for texture. No base photo - these two layers per
                      option are the entire preview. */}
                  {selectedHardwareOption ? (
                    <>
                      <div
                        className="mosk-preview-surface"
                        style={buildMoskLayerSurfaceStyle(MOSKITIERY_PROFILE_DEFAULT_LAYER_URL, selectedHardwareOption.color, "solid")}
                      />
                      <div
                        className="mosk-preview-overlay"
                        style={{
                          backgroundImage: `url(${optimizeImageUrl(MOSKITIERY_PROFILE_DEFAULT_LAYER_URL, 500)})`,
                          opacity: 0.42,
                        }}
                      />
                    </>
                  ) : null}
                  {selectedMesh ? (
                    <>
                      <div
                        className="mosk-preview-surface"
                        style={buildMoskLayerSurfaceStyle(MOSKITIERY_MESH_LAYER_URL, selectedMesh.color, "mesh")}
                      />
                      <div
                        className="mosk-preview-overlay"
                        style={{
                          backgroundImage: `url(${optimizeImageUrl(MOSKITIERY_MESH_LAYER_URL, 500)})`,
                          opacity: 0.46,
                        }}
                      />
                    </>
                  ) : null}
                </div>
                <dl>
                  <div>
                    <dt>Kolor profilu</dt>
                    <dd>{selectedHardwareOption?.label || "--"}</dd>
                  </div>
                  <div>
                    <dt>Kolor siatki</dt>
                    <dd>{selectedMesh?.label || "--"}</dd>
                  </div>
                  <div>
                    <dt>Rozmiar</dt>
                    <dd>{hasValidDimensions ? `${widthNum} × ${heightNum} mm` : "--"}</dd>
                  </div>
                  <div>
                    <dt>Ilość</dt>
                    <dd>{quantityNum} szt.</dd>
                  </div>
                </dl>
              </div>
              <div className="hero-product-mini-summary-price">
                <div className="hero-product-mini-summary-price-details">
                  <div>
                    <dt>Obwód</dt>
                    <dd>
                      {perimeterMeters !== null
                        ? `${perimeterMeters.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`
                        : "--"}
                    </dd>
                  </div>
                  <div>
                    {/* Audit 2026-09-13: the total never matched "obwód x
                        cena za mb" (4,40 m x 23,92 zł = 105 zł, charged
                        119,60 zł for 5 mb) and nothing on screen said why
                        until the "i" tooltip. Spelling out the billed
                        whole-meter figure here is what makes the sum add up. */}
                    <dt>Rozliczamy</dt>
                    <dd>{billedMeters !== null ? `${billedMeters} mb (każdy rozpoczęty metr)` : "--"}</dd>
                  </div>
                  <div>
                    <dt>Cena za 1 mb</dt>
                    <dd>
                      {promoActive && promoPreview ? (
                        <>
                          <span className="price-per-mb-standard">
                            {moskPricePerMbPromo.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł
                          </span>
                          <span className="price-per-mb-promo pl-price-sezon-active">
                            {applyPromoToPrice(moskPricePerMbPromo, promoPreview)!.toLocaleString(
                              "pl-PL",
                              { minimumFractionDigits: 2, maximumFractionDigits: 2 },
                            )}{" "}
                            zł
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="price-per-mb-promo">
                            {moskPricePerMbPromo.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł
                          </span>
                          {MOSKITIERY_RAMKOWE_PRICE_ON_PROMO ? (
                            <span className="price-per-mb-standard">
                              {moskPricePerMbStandard.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł
                            </span>
                          ) : null}
                        </>
                      )}
                    </dd>
                  </div>
                </div>
                <div className="hero-product-mini-summary-price-final">
                  {promoDiscountedTotal !== null && !isCalculatingPrice ? (
                    <span className="price-final-original">
                      {dimensionTotalPrice!.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł
                    </span>
                  ) : null}
                  <strong className={isCalculatingPrice ? "is-calculating" : ""}>
                    {isCalculatingPrice
                      ? "Obliczam…"
                      : promoDiscountedTotal !== null
                        ? `${promoDiscountedTotal.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`
                        : dimensionTotalPrice !== null
                          ? `${dimensionTotalPrice.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`
                          : "Podaj wymiary"}
                  </strong>
                </div>
              </div>
              {showLeftoverHint ? (
                <div className="leftover-savings-banner">
                  <span className="leftover-savings-banner-icon" aria-hidden="true">
                    🧵
                  </span>
                  <p className="leftover-savings-banner-text">
                    Skonfiguruj kolejną moskitierę i zaoszczędź{" "}
                    <strong>
                      {leftoverCapacity!.leftoverValue.toLocaleString("pl-PL", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{" "}
                      zł
                    </strong>
                    , wykorzystując pozostały obwód (
                    {leftoverCapacity!.leftoverMeters.toLocaleString("pl-PL", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{" "}
                    m).
                  </p>
                  <button
                    type="button"
                    className="leftover-savings-info-button"
                    onClick={() => {
                      trackShopStep("open_modal", "leftover_savings_info", { product_slug: "moskitiery-ramkowe" });
                      setLeftoverInfoOpen(true);
                    }}
                    aria-label="Zobacz, jak liczymy oszczędność"
                    title="Zobacz, jak liczymy oszczędność"
                  >
                    i
                  </button>
                </div>
              ) : null}
              {leftoverInfoOpen && leftoverCapacity ? (
                <div
                  className="leftover-savings-info-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Jak liczymy oszczędność"
                  onClick={() => setLeftoverInfoOpen(false)}
                >
                  <div className="leftover-savings-info-modal-shell" onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      className="leftover-savings-info-modal-close"
                      onClick={() => setLeftoverInfoOpen(false)}
                      aria-label="Zamknij"
                    >
                      ✕
                    </button>
                    <h3>Skąd bierze się oszczędność?</h3>
                    <p>
                      Moskitiery rozliczamy za każdy <strong>rozpoczęty metr bieżący</strong> obwodu. Przy obwodzie{" "}
                      {(perimeterMeters ?? 0).toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
                      m płacisz za pełne <strong>{billedMeters} m</strong> - zostaje Ci{" "}
                      <strong>
                        {leftoverCapacity.leftoverMeters.toLocaleString("pl-PL", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}{" "}
                        m
                      </strong>{" "}
                      już opłaconego obwodu.
                    </p>
                    <p>
                      Skonfiguruj kolejną moskitierę i wykorzystaj niewykorzystany obwód - koszyk automatycznie
                      policzy wspólne rozliczenie obwodu wszystkich moskitier w zamówieniu i naliczy realną zniżkę
                      przy podsumowaniu.
                    </p>
                    <button
                      type="button"
                      className="leftover-savings-info-modal-cta"
                      onClick={() => setLeftoverInfoOpen(false)}
                    >
                      Rozumiem
                    </button>
                  </div>
                </div>
              ) : null}
              {/* Promocja ilościowa „CAŁY DOM" (29.10.2026, w miejsce banera
                  SEZON20 z aktywacją i odliczaniem): stała linia przy cenie,
                  rabat nalicza koszyk z reguł CRM (lib/bundle-discount.ts).
                  Baner z kodem (promoPreview/promoActive wyżej) wraca tylko po
                  włączeniu SEASONAL_PROMO_ENABLED w lib/promo.ts. Od 31.10
                  z ceną: kafle z ceną za sztukę przy 1 / 2 / 3+ szt. */}
              {dimensionTotalPrice !== null && hasValidDimensions ? (
                <QtyPromoTiers
                  productSlug="moskitiery-ramkowe"
                  total={dimensionTotalPrice}
                  units={quantityNum}
                  widthMm={widthNum}
                  heightMm={heightNum}
                />
              ) : (
                <div className="hero-product-promo-banner is-active">
                  <span className="hero-product-promo-banner-text">
                    🏠 Promocja <strong>{QTY_PROMO.name}</strong>: {QTY_PROMO.tagline}. Naliczy się w koszyku.
                  </span>
                  <a className="hero-product-promo-banner-cta" href={QTY_PROMO.rulesHref}>
                    Zasady
                  </a>
                </div>
              )}
              {missingChoice ? (
                <p className="mosk-missing-choice" role="alert">
                  {missingChoice === "mesh"
                    ? "Wybierz jeszcze kolor siatki (krok 2) - bez niego nie zrobimy moskitiery."
                    : "Wybierz jeszcze kolor profilu (krok 1)."}
                </p>
              ) : null}
              <button
                type="button"
                className="hero-product-add-to-cart"
                onClick={handleSubmit}
                disabled={isCalculatingPrice || dimensionTotalPrice === null || dimensionsBlocked}
              >
                {selectedMesh ? submitLabel : "Wybierz kolor siatki"}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="hero-product-config-hint">Wybierz kolor profilu, aby przejść do kolejnego kroku.</p>
      )}

      {surchargeModal && typeof document !== "undefined"
        ? createPortal(
            // Portaled straight to <body> - .hero-product-config-panel (this
            // component's usual ancestor) carries a permanent `transform`
            // from its own fade-in animation, which makes IT the containing
            // block for any position:fixed descendant instead of the real
            // viewport. Rendered inline, this modal was positioning/sizing
            // itself against that panel's own (scrolled, cramped-on-mobile)
            // box - "wyskakuje poza ekranem, trzeba przeskrolować" (user
            // feedback 2026-09-09). Same root cause MobileOverlayPortal in
            // app/page.tsx works around for the "Dodano do koszyka!" toast;
            // a real dialog belongs on <body> unconditionally, not just on
            // mobile.
            <div className="surcharge-modal" role="dialog" aria-modal="true" aria-label="Dopłata za przesyłkę dłużycową">
              <div className="surcharge-modal-shell">
                <h3>Przesyłka dłużycowa</h3>
                <p>
                  Przy tym rozmiarze zamówienie wymaga jednorazowej dopłaty logistycznej{" "}
                  <strong>
                    {surchargeModal.amount.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł
                  </strong>{" "}
                  za przesyłkę dłużycową (dopłata dotyczy całego zamówienia, nie każdej pozycji osobno).
                </p>
                <div className="surcharge-modal-actions">
                  <button type="button" className="surcharge-modal-decline" onClick={handleDeclineSurcharge}>
                    Zmień wymiar
                  </button>
                  <button type="button" className="surcharge-modal-accept" onClick={handleAcceptSurcharge}>
                    Akceptuję dopłatę
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {!onZoom && internalZoomPreview ? (
        <div
          className="config-option-preview-modal"
          role="dialog"
          aria-modal="true"
          aria-label={internalZoomPreview.title}
          onClick={() => setInternalZoomPreview(null)}
        >
          <div className="config-option-preview-shell" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              className="config-option-preview-close"
              onClick={() => setInternalZoomPreview(null)}
              aria-label="Zamknij podgląd"
            >
              ×
            </button>
            {internalZoomPreview.urls.length > 1 ? (
              <button
                type="button"
                className="config-option-preview-nav is-prev"
                aria-label="Poprzednie zdjęcie"
                onClick={() =>
                  setInternalZoomPreview((prev) => {
                    if (!prev) return prev;
                    const nextIndex = (prev.index - 1 + prev.urls.length) % prev.urls.length;
                    return { ...prev, index: nextIndex };
                  })
                }
              >
                ‹
              </button>
            ) : null}
            {internalZoomPreview.urls.length > 1 ? (
              <button
                type="button"
                className="config-option-preview-nav is-next"
                aria-label="Następne zdjęcie"
                onClick={() =>
                  setInternalZoomPreview((prev) => {
                    if (!prev) return prev;
                    const nextIndex = (prev.index + 1) % prev.urls.length;
                    return { ...prev, index: nextIndex };
                  })
                }
              >
                ›
              </button>
            ) : null}
            <img
              src={optimizeImageUrl(internalZoomPreview.urls[internalZoomPreview.index], 1200, 80)}
              alt={internalZoomPreview.title}
              className="config-option-preview-image"
              loading="eager"
            />
            <p>
              {internalZoomPreview.title}
              {internalZoomPreview.urls.length > 1 ? ` • ${internalZoomPreview.index + 1}/${internalZoomPreview.urls.length}` : ""}
            </p>
          </div>
        </div>
      ) : null}

      {promoExitModalOpen ? (
        // PromoSaveModal self-portals straight to document.body (same as
        // save-share-widget.tsx's own modal) - no MobileOverlayPortal needed.
        <PromoSaveModal
          quoteCode={promoExitQuoteCode}
          remainingMs={promoExitRemainingMs}
          variant={promoExitAutoActivated ? "activated" : "reminder"}
          shareUrl={
            promoExitQuoteCode
              ? `https://sklep.keika.pl/wizyta/${encodeURIComponent(promoExitQuoteCode)}`
              : "https://sklep.keika.pl/"
          }
          onClose={closePromoExitModal}
        />
      ) : null}

      {enableSaveShareBanner ? (
        <SaveShareWidget
          headerSlotId="header-save-share-slot"
          productSlug="moskitiery-ramkowe"
          productLabel="Moskitiery ramkowe"
          priceLine={
            dimensionTotalPrice !== null
              ? `, ${dimensionTotalPrice.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`
              : ""
          }
          buildPosition={() =>
            selectedHardwareOption && selectedMesh && dimensionTotalPrice !== null
              ? buildRescuePosition({
                  productSlug: "moskitiery-ramkowe",
                  productLabel: "Moskitiery ramkowe",
                  hardwareLabel: selectedHardwareOption.label || "",
                  meshLabel: selectedMesh.label || "",
                  widthMm: widthNum,
                  heightMm: heightNum,
                  qty: quantityNum,
                  total: dimensionTotalPrice,
                })
              : null
          }
        />
      ) : null}
    </>
  );
}
