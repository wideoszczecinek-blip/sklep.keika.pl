"use client";
import { NumericDone, numericEntryKey } from "@/app/components/numeric-entry";

// The plisy (pleated blind) configurator: kolor mechanizmu -> kolekcja
// tkaniny -> kolor tkaniny, then (2026-09-09) a live preview + a repeatable
// wymiary/ilość entry building up a whole SET of positions (same mount/
// hardware/fabric, different window sizes) with a running per-position and
// grand total, flushed to the cart by one final add-to-cart button - see
// handleFinalSubmit. Mirrors features/rolety-dachowe/ConfiguratorPanel.tsx's
// structure for the swatch steps (same accordion steps, same
// scroll-into-view handling, same add-to-cart contract) with two
// differences: no window-model-library step (plisy are sized directly to
// the actual opening, not looked up by window producer/model), and its
// option/price data is fetched live from the CRM (see shared.ts) rather
// than hardcoded - the business owner is expected to keep editing it
// directly in the CRM admin panel, and a live fetch means those edits show
// up without a frontend redeploy.
import { useEffect, useMemo, useRef, useState } from "react";
import { WizButton } from "@/features/wizualizator/WizEntry";
import { DIMENSION_UNIT_STORAGE_KEY, inputToMm, looksLikeCm as wygladaNaCm, mmToInput, readStoredUnit, timesTenFix as poprawkaJednostki, type DimensionUnit } from "@/features/plisy/wymiary";
import { WIZ_PICK_EVENT, type WizPickDetail, type WizPosition } from "@/lib/wizualizator/flag";
import { createPortal } from "react-dom";
import { optimizeImageUrl } from "@/lib/image-optim";
import { CART_QTY_MAX } from "@/lib/cart";
import { useProductPriceAdjustment } from "@/lib/price-adjustment";
import { trackShopStep } from "@/lib/track-step";
import { clearConfiguratorState, reportConfiguratorState } from "@/lib/configurator-state";
import { ASSISTANT_APPLY_EVENT, takePendingAssistantApply, type AssistantApply } from "@/lib/assistant";
import { usePlisyFavourites } from "@/lib/plisy-favourites";
import { useBackToClose } from "@/lib/use-back-to-close";
import { applyPromoToPrice, getPromoRemainingMs, promoLabel, promoName, QTY_PROMO, type PromoPreview } from "@/lib/promo";
import { useBundleDiscountRules } from "@/lib/bundle-discount";
import { ensurePromoQuoteCode } from "@/lib/promo-save";
import PromoSaveModal from "@/app/components/promo-save-modal";
import InstallmentOffer from "@/app/components/installment-offer";
import PlisaPreview from "./PlisaPreview";
import PlisyMeasureGuide, { measureModeForMount } from "./MeasureGuide";
import MeasureShare from "./MeasureShare";
import PlisyFabricGallery from "./FabricGallery";
import { useSamplesEnabled } from "@/lib/samples";
import { PlisyCollectionVisual, plisyCollectionKind, plisyCollectionMeta, plisyColorCountLabel } from "./CollectionVisual";
import PlisyCollectionBackdrop from "./CollectionBackdrop";
import UnitAskModal from "./UnitAskModal";
import { QtyPromoTiers } from "@/app/components/promo-countdown-banner";
import {
  applyPriceDeltas,
  buildPlisyHardwareSwatchStyle,
  calcPlisyPrice,
  isPlisyMountNonInvasive,
  joinPlisyMountLabel,
  splitPlisyMountLabel,
  plisyOversizeSurcharge,
  plisySagWarningWidthMm,
  PLISY_BRACKET_COLORS,
  PLISY_OVERSIZE_WIDTH_MM,
  fetchPlisyProfile,
  formatPriceDeltaBadge,
  plisyGroupMatches,
  plisySwatchMatches,
  withCartFabric,
  findPlisyMountByLabel,
  plisyMountLabel,
  plisyMountNazwa,
  plisyMountShortNote,
  type FabricGroup,
  type FabricSwatch,
  type MountOption,
  type ConfiguratorInitialValues,
  type ConfiguratorResult,
  type PlisyProfile,
} from "./shared";

type ZoomPreview = { title: string; urls: string[]; index: number };

// One line of the customer's set: same mount/hardware/fabric (chosen once,
// shared by the whole set) but its own width/height/qty - see the
// "positions" state below for how these get built up before a single final
// add-to-cart flushes all of them at once.
// Sam rozmiar - bez ceny. Odkąd wymiary są krokiem 1 (przebudowa
// 2026-09-24), w chwili dodawania pozycji nie znamy jeszcze mechanizmu ani
// kolekcji. Cena każdej pozycji liczy się z bieżącego wyboru
// (priceForSize), dzięki czemu zmiana kolekcji przelicza cały zestaw i przy
// wyborze kolekcji można pokazać cenę TYCH okien.
type PlisyPosition = {
  wiz?: WizPosition;
  notes?: string;
  id: string;
  /** Szerokość JEDNEJ plisy (przy podziale - połowa okna). */
  widthMm: number;
  heightMm: number;
  /** Liczba plis (przy podziale - 2 na każde okno). */
  qty: number;
  /** Okno szersze niż jedna plisa (właściciel, 2026-10-01): klient podaje
   * łączną szerokość, my dzielimy na dwie równe plisy. Tu łączna szerokość
   * okna; widthMm/qty powyżej opisują już same plisy. */
  splitFromMm?: number;
};

/** Okna na pozycję: przy podziale qty to plisy (2 na okno). */
function wizRows(positions: WizPosition[] = []): PlisyPosition[] {
  return positions.map((wiz, index) => ({ id: `wiz-${index}`, widthMm: 0, heightMm: 0, qty: 1, wiz, notes: wiz.room }));
}

function windowsInPosition(position: PlisyPosition): number {
  return position.splitFromMm ? Math.max(1, Math.round(position.qty / 2)) : position.qty;
}

/** "200 × 120 cm (2 plisy po 100 cm)" albo "60 × 120 cm". */
function positionSizeLabel(position: PlisyPosition): string {
  if (position.splitFromMm) {
    return `${position.splitFromMm / 10} × ${position.heightMm / 10} cm (2 plisy po ${position.widthMm / 10} cm)`;
  }
  return `${position.widthMm / 10} × ${position.heightMm / 10} cm`;
}

/** Informacja o możliwym ugięciu profilu przy szerokich plisach - ten sam
 * tekst, który klient do 2026-10-01 musiał zaakceptować przyciskiem. Teraz
 * tylko informuje; jej wyświetlenie zapisujemy po naszej stronie
 * (sag_notice_shown + flaga pozycji w koszyku). */
function PlisySagNotice({ limitMm }: { limitMm: number }) {
  return (
    <div className="plisy-sag-notice is-info" role="note">
      <p>
        <strong>Szerokość powyżej {limitMm / 10} cm.</strong> Przy tej szerokości profil aluminiowy może się lekko ugiąć pod
        ciężarem tkaniny (grawitacja). To naturalne zjawisko — nie wpływa na działanie plisy, jedynie na jej estetykę.
      </p>
    </div>
  );
}

/** "1 pozycja" / "2 pozycje" / "5 pozycji" - nagłówek zwiniętego kroku 1. */
function pozycjeLabel(count: number): string {
  if (count === 1) return "1 pozycja";
  const last = count % 10;
  const lastTwo = count % 100;
  if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${count} pozycje`;
  return `${count} pozycji`;
}

function formatZl(value: number): string {
  return `${value.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
}

// Dimensions step (plisy landing analysis 2026-09-17). Half of everyone who
// got as far as picking a fabric colour typed nothing here and left; the
// two live samples of what they DID type were "60" and "120" - centimetres,
// the unit the ad and every competitor speak - rejected by a mm-only field
// whose error quoted a range no plisa is even made in. So: the same cm/mm
// toggle moskitiery-ramkowe has (shared localStorage key, so a customer
// who set mm there keeps mm here), cm by default, a "that looks like cm"
// nudge when mm is on and both numbers are tiny, the SEZON20 price the
// cart will actually charge next to the regular one, and a way out for the
// customer who simply hasn't measured yet (openMeasureLater).
// (funkcje jednostek i podpowiedzi „czy chodziło o…” - features/plisy/wymiary.ts, wspólne z wizualizatorem)

// Steps 1-4 survive a remount and a return visit for a week: the customer
// who left to measure (or came back through "Konfiguruj to okno" up top,
// which remounts the panel with the size) finds mount, colours and fabric
// exactly as picked. Never read for a /koszyk edit - that one carries its
// own values.
const DRAFT_STORAGE_KEY = "keika_plisy_draft_v1";
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type PlisyDraft = {
  positions?: WizPosition[];
  mountId?: string;
  bracketColorId?: string;
  hardwareId?: string;
  fabricGroupId?: string;
  fabricId?: string;
  savedAt?: number;
};

function readDraft(): PlisyDraft | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PlisyDraft;
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.savedAt || Date.now() - parsed.savedAt > DRAFT_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeDraft(draft: PlisyDraft) {
  try {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch {
    /* private mode / quota - the draft is a convenience, nothing depends on it */
  }
}

/** Kolekcja opisana przeznaczeniem (3.11, plan Agencji) - nazwa handlowa zostaje mniejsza pod spodem. */
function przeznaczenieKolekcji(group: { id: string; label: string }): string {
  const k = `${group.id} ${group.label}`.toLowerCase();
  if (/duo[- ]?(blackout|termo)|termo/.test(k)) return "Zaciemnienie i izolacja";
  if (/duo|plaster/.test(k)) return "Dodatkowa izolacja";
  if (/blackout|podgum/.test(k)) return "Zaciemnia, do sypialni";
  if (/reflex/.test(k)) return "Odbija słońce, mniej nagrzewania";
  if (/clasic|klasycz/.test(k)) return "Przepuszcza światło";
  return "";
}

export default function ConfiguratorPanel({
  initialValues,
  submitLabel,
  onSubmit,
  onAddVariant,
  onZoom,
  promo = null,
}: {
  /** The ACTIVE SEZON20 preview (null while the code isn't switched on):
   * every price in this panel then shows the discounted amount the cart
   * will charge next to the struck regular one. ConfiguratorResult's
   * unitPrice is untouched - the cart applies the code itself. */
  promo?: PromoPreview | null;
  initialValues?: ConfiguratorInitialValues;
  submitLabel: string;
  onSubmit: (result: ConfiguratorResult) => void;
  // Used by handleFinalSubmit for every position in the customer's set
  // except the last one - same mount/hardware/fabric selection, just a
  // different width/height/qty per position. Kept fully separate from
  // onSubmit so only the very last position triggers the parent's "Dodano
  // do koszyka!" takeover screen; the earlier ones add quietly.
  onAddVariant?: (result: ConfiguratorResult) => void;
  onZoom?: (preview: ZoomPreview) => void;
}) {
  // Korekta procentowa ceny produktu z CRM (lib/price-adjustment.ts) - dokłada
  // się do korekty profilu cen sklepu.
  const priceAdjustmentPercent = useProductPriceAdjustment("plisy");
  const [profile, setProfile] = useState<PlisyProfile | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let backgroundRetries = 0;
    let failedOnce = false;
    setLoadState("loading");
    // load_ms = czas samego wczytania profilu. ms_since_nav liczy od wejścia na stronę, więc panel
    // otwarty po kilku minutach (edycja w koszyku, kolejne okno) wyglądał w CRM jak "wolny konfigurator".
    const load = () => {
      const startedAt = performance.now();
      fetchPlisyProfile().then((result) => {
        if (cancelled) return;
        if (!result || result.hardware.length === 0 || result.fabricGroups.length === 0) {
          if (!failedOnce) {
            failedOnce = true;
            setLoadState("error");
            trackShopStep("configurator_load_failed", "plisy", { ms_since_nav: Math.round(performance.now()), load_ms: Math.round(performance.now() - startedAt) });
          }
          // 8.12.2026: 19 wejść w 30 dni utknęło na komunikacie o błędzie (słaby zasięg, chwilowy brak
          // odpowiedzi CRM) - próbujemy dalej w tle, a gdy się uda, konfigurator po prostu się pojawia.
          if (backgroundRetries < 4) {
            backgroundRetries += 1;
            retryTimer = setTimeout(load, 15000);
          }
          return;
        }
        // Klient wraca z tkaniną wycofaną z oferty (koszyk / zapisana wycena) - dokładamy ją tylko dla niego.
        setProfile(withCartFabric(result, initialValues?.fabricGroupLabel, initialValues?.fabricLabel));
        setLoadState("ready");
        trackShopStep(failedOnce ? "configurator_recovered" : "configurator_ready", "plisy", { ms_since_nav: Math.round(performance.now()), load_ms: Math.round(performance.now() - startedAt) });
      });
    };
    const onOnline = () => {
      if (!failedOnce || cancelled) return;
      if (retryTimer) clearTimeout(retryTimer);
      load();
    };
    load();
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // A /koszyk edit arrives with its own choices (ids or labels); a fresh
  // configuration - or one that only brought a size from the "Ile za Twoje
  // okno?" block up top - is seeded from the saved draft, see readDraft().
  const isCartEdit = Boolean(
    initialValues && Object.keys(initialValues).some((key) => key !== "widthMm" && key !== "heightMm" && key !== "qty"),
  );
  const [draftSeed] = useState<PlisyDraft | null>(() => (isCartEdit ? null : readDraft()));
  // A returning visitor whose steps 1-4 came back from the 7-day draft
  // (2026-09-18): the one signal we had none of - how many people come back
  // and how many of those finish. Once per mount.
  useEffect(() => {
    if (!draftSeed || !draftSeed.savedAt) return;
    const ageHours = Math.round((Date.now() - draftSeed.savedAt) / 36e5);
    if (ageHours < 1) return; // same-session remount (e.g. quick-price -> configurator), not a return
    trackShopStep("draft_restored", "plisy", { age_h: ageHours, mount: draftSeed.mountId || "", fabric: draftSeed.fabricId || "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const seed: PlisyDraft & ConfiguratorInitialValues = { ...(draftSeed ?? {}), ...(initialValues ?? {}) };
  const [selectedMountId, setSelectedMountId] = useState(seed.mountId || "");  // "Jak mierzyć?" as a full modal on top of everything (owner, 2026-09-16:
  // "w modalu zupełnie na wierzchu - duży, żeby nie rozjeżdżał
  // konfiguratora"). Locked to the mounting system chosen in step 1, so the
  // customer sees only the measurement that applies to them. Portaled to
  // <body>: .hero-product-config-panel gets a transform on mobile, which
  // would otherwise trap a position:fixed modal inside it.
  const [measureGuideOpen, setMeasureGuideOpen] = useState(false);
  // Fabric carousel (big photos + "Wybierz tę tkaninę"); null = closed,
  // otherwise the index into the current collection swatches.
  const [fabricGalleryIndex, setFabricGalleryIndex] = useState<number | null>(null);
  // Próbki tkanin (27.10.2026): wejście „Zamów bezpłatne próbki” - do akceptacji tylko z linkiem testowym (lib/samples.ts).
  const samplesEnabled = useSamplesEnabled();
  useEffect(() => {
    if (!measureGuideOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMeasureGuideOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [measureGuideOpen]);
  // Zmiana sposobu montażu po wpisaniu wymiarów = wymiary są do wyrzucenia,
  // bo bezinwazyjny mierzy się zupełnie inaczej niż przykręcany (właściciel,
  // 2026-09-24: "jak klient zmieni na bezinwazyjny to potrzebujemy INNYCH
  // wymiarów (!)"). Od 2026-10-01 bez blokującego alertu z dwoma
  // przyciskami (18 z 22 osób wychodziło na nim ze strony): wymiary czyścimy
  // od razu, a przy polach pokazujemy, jak mierzyć pod nowy montaż.
  const [remeasureHint, setRemeasureHint] = useState<string | null>(null);
  // Montaż, na który klient chce przejść, mając już wpisane wymiary - czeka
  // na potwierdzenie w alercie (handleMountChange).
  const [pendingMount, setPendingMount] = useState<MountOption | null>(null);
  // Krok 1 (montaż) startuje rozwinięty przy świeżej konfiguracji - montaż
  // przykręcany jest wybrany domyślnie, ale klient ma go widzieć. Edycja z
  // koszyka, i wejście z szybkiej wyceny (wymiary już są), otwiera go
  // zwiniętego - pod nim od razu wymiary i cena.
  const [stepMountCollapsed, setStepMountCollapsed] = useState(
    Boolean(isCartEdit || (initialValues?.widthMm && initialValues?.heightMm)),
  );
  // Opis kolekcji przeniesiony z kafelka do modalu (właściciel, 2026-09-24:
  // "za dużo treści pod swatchami").
  const [collectionInfoId, setCollectionInfoId] = useState("");
  // Edytowana pozycja zestawu (null = wpisywana nowa). Deklarowana tu,
  // wysoko, bo effectivePositions poniżej jej potrzebuje.
  const [editingPositionId, setEditingPositionId] = useState<string | null>(null);

  const [selectedHardwareId, setSelectedHardwareId] = useState(seed.hardwareId || "");
  // Bracket colour of the non-invasive mount (owner, 2026-09-16): a
  // required sub-step right after the rail colour, only when "Bezinwazyjny"
  // is the chosen mount. Resolved from the cart label on /koszyk's edit.
  const [selectedBracketId, setSelectedBracketId] = useState(() => {
    if (seed.bracketColorId) return seed.bracketColorId;
    const { bracketLabel } = splitPlisyMountLabel(seed.mountLabel);
    return PLISY_BRACKET_COLORS.find((entry) => entry.label === bracketLabel)?.id || "";
  });
  const [stepBracketCollapsed, setStepBracketCollapsed] = useState(Boolean(selectedBracketId));
  const [stepOneChosen, setStepOneChosen] = useState(Boolean(seed.hardwareId));
  const [stepOneCollapsed, setStepOneCollapsed] = useState(Boolean(seed.hardwareId));

  const [selectedFabricGroupId, setSelectedFabricGroupId] = useState(seed.fabricGroupId || "");
  const [stepTwoCollapsed, setStepTwoCollapsed] = useState(Boolean(seed.fabricGroupId));

  const [selectedFabricId, setSelectedFabricId] = useState(seed.fabricId || "");
  const [stepThreeCollapsed, setStepThreeCollapsed] = useState(Boolean(seed.fabricId));

  // Wizualizator „Twoje okno”: „Zamów tę plisę” przenosi tkaninę i kolor
  // listew z wizualizacji prosto do kroków (montaż i wymiary klient wybiera sam).
  useEffect(() => {
    const onPick = (e: Event) => {
      const d = (e as CustomEvent<WizPickDetail>).detail || {};
      if (d.requireDimensions) {
        setWidth("");
        setHeight("");
        setPositions(wizRows(d.positions));
        setStepDimsCollapsed(false);
        setEditingPositionId(null);
      }
      if (d.hardwareId) {
        setSelectedHardwareId(d.hardwareId);
        setStepOneChosen(true);
        setStepOneCollapsed(true);
      }
      if (d.fabricGroupId) {
        setSelectedFabricGroupId(d.fabricGroupId);
        setStepTwoCollapsed(true);
      }
      if (d.fabricId) {
        setSelectedFabricId(d.fabricId);
        setStepThreeCollapsed(true);
      }
      trackShopStep("wiz_wybor_w_konfiguratorze", d.fabricId || "", { hardware: d.hardwareId || "" });
    };
    window.addEventListener(WIZ_PICK_EVENT, onPick);
    return () => window.removeEventListener(WIZ_PICK_EVENT, onPick);
  }, []);

  const [dimensionUnit, setDimensionUnit] = useState<DimensionUnit>(readStoredUnit);
  const [width, setWidth] = useState(() => (initialValues?.widthMm ? mmToInput(initialValues.widthMm, readStoredUnit()) : ""));
  const [height, setHeight] = useState(() => (initialValues?.heightMm ? mmToInput(initialValues.heightMm, readStoredUnit()) : ""));
  const [positionNotes, setPositionNotes] = useState(initialValues?.notes || "");
  const [quantity, setQuantity] = useState(initialValues?.qty ? String(initialValues.qty) : "1");
  const lastTrackedDimsRef = useRef("");

  // Przełącznik NIE przelicza wpisanych liczb (właściciel, 2026-09-24):
  // kto wpisał 55, myśląc o centymetrach, po przełączeniu na cm ma mieć 55
  // cm, a nie 5,5 cm. Jednostka zmienia się pod wpisaną wartością - to samo
  // robi podpowiedź "Tak, to centymetry" przy podejrzanie małych liczbach.
  function switchDimensionUnit(next: DimensionUnit) {
    if (next === dimensionUnit) return;
    setDimensionUnit(next);
    try {
      window.localStorage.setItem(DIMENSION_UNIT_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
    trackShopStep("dimension_unit", "plisy", { unit: next, converted: false });
  }
  // Wymiary/ilość is its own accordion too (2026-09-09, /koszyk's edit
  // modal) - same "collapsed if already known" rule as every step above,
  // so an existing cart item opens with EVERY choice tucked behind a
  // "Zmień" and the customer clicks whichever one they actually want to
  // change. A fresh configuration (no initialValues) still opens this
  // expanded, unaffected - there's nothing yet to collapse it around.
  // Only a /koszyk edit opens with the size tucked away - a size that came
  // from the quick-price block up top stays open with the price under it.
  const [stepDimsCollapsed, setStepDimsCollapsed] = useState(
    Boolean(isCartEdit && initialValues?.widthMm && initialValues?.heightMm),
  );
  // Ulubione tkaniny z landingu (serduszka przy próbnikach) - w kroku koloru
  // tkaniny wracają jako skrót, także gdy pochodzą z innej kolekcji.
  const { isFavourite: isFavouriteSwatch, toggle: toggleFavouriteSwatch, ids: favouriteIds } = usePlisyFavourites();
  const [internalZoomPreview, setInternalZoomPreview] = useState<ZoomPreview | null>(null);

  // "Nie masz jeszcze wymiarów?" - the save/share modal in its "measure"
  // variant: the same resume link the SEZON20 flows use (the quote code
  // remembers the visit), framed around coming back once the window is
  // measured. The draft above brings steps 1-4 back on return.
  const [measureSave, setMeasureSave] = useState<{ quoteCode: string; shareUrl: string; remainingMs: number } | null>(null);
  const [measureSaveBusy, setMeasureSaveBusy] = useState(false);

  // "Wstecz" zamyka wierzchni modal (instrukcja pomiaru, galeria tkanin,
  // opis kolekcji, powiększenie, zapis wyceny), nie cofa strony.
  useBackToClose(measureGuideOpen, () => setMeasureGuideOpen(false));
  useBackToClose(fabricGalleryIndex !== null, () => setFabricGalleryIndex(null));
  useBackToClose(Boolean(collectionInfoId), () => setCollectionInfoId(""));
  useBackToClose(Boolean(internalZoomPreview), () => setInternalZoomPreview(null));
  useBackToClose(Boolean(measureSave), () => setMeasureSave(null));
  async function openMeasureLater() {
    if (measureSaveBusy) return;
    setMeasureSaveBusy(true);
    trackShopStep("measure_later_open", "plisy", {
      mount: measureModeForMount(selectedMountId),
      fabric: selectedFabricId || "",
    });
    try {
      const state = await ensurePromoQuoteCode("plisy");
      const quoteCode = state?.quoteCode || "";
      setMeasureSave({
        quoteCode,
        shareUrl: quoteCode
          ? `https://sklep.keika.pl/wizyta/${encodeURIComponent(quoteCode)}`
          : "https://sklep.keika.pl/?produkt=plisy",
        remainingMs: getPromoRemainingMs(),
      });
    } finally {
      setMeasureSaveBusy(false);
    }
  }

  // The customer's whole set, built up one size at a time via "+ Dodaj
  // kolejną" below - same mount/hardware/fabric for every position, only
  // width/height/qty differ. Nothing here reaches the cart until the single
  // final add-to-cart button flushes the whole set (see handleFinalSubmit).
  const [positions, setPositions] = useState<PlisyPosition[]>(() => wizRows(draftSeed?.positions));

  useEffect(() => {
    if (isCartEdit) return;
    if (!selectedMountId && !selectedHardwareId && !selectedFabricGroupId && !selectedFabricId) return;
    writeDraft({
      mountId: selectedMountId,
      bracketColorId: selectedBracketId,
      hardwareId: selectedHardwareId,
      fabricGroupId: selectedFabricGroupId,
      fabricId: selectedFabricId,
    });
  }, [isCartEdit, selectedMountId, selectedBracketId, selectedHardwareId, selectedFabricGroupId, selectedFabricId]);

  const stepOneRef = useRef<HTMLButtonElement | null>(null);
  const stepTwoRef = useRef<HTMLButtonElement | null>(null);
  const stepThreeRef = useRef<HTMLButtonElement | null>(null);
  const stepFourRef = useRef<HTMLDivElement | null>(null);

  // Identical containment logic to every other configurator in this shop -
  // see rolety-dachowe/ConfiguratorPanel.tsx's twin function for the full
  // reasoning (desktop stays inside .hero-product-config-panel's own
  // scrollbox; mobile falls through to .hero-full).
  function scrollStepIntoView(target: HTMLElement | null) {
    if (!target) return;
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
      return;
    }
    const container = target.closest(".hero-full") as HTMLElement | null;
    if (!container || container.scrollHeight <= container.clientHeight) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const delta = targetRect.top - containerRect.top - 96;
    const nextTop = Math.max(0, Math.min(container.scrollTop + delta, container.scrollHeight - container.clientHeight));
    container.scrollTo({ top: nextTop, behavior: "smooth" });
  }

  function openZoom(preview: ZoomPreview) {
    trackShopStep("gallery_zoom_open", preview?.title || "plisy", { image_index: preview?.index ?? 0 });
    if (onZoom) onZoom(preview);
    else setInternalZoomPreview(preview);
  }

  // Montaż przykręcany do listwy (w CRM: "STANDARD") jest domyślny. Wymiary
  // są krokiem 1, a to montaż decyduje, JAK klient mierzy okno - bez
  // domyślnego montażu krok 1 nie miałby instrukcji pomiaru. Klient może go
  // zmienić; wtedy wymiary czyścimy i mówimy, jak mierzyć pod nowy montaż.
  useEffect(() => {
    if (!profile || selectedMountId) return;
    const standard = profile.mountOptions.find(
      (option) => !isPlisyMountNonInvasive(option.id) && !isPlisyMountNonInvasive(option.label),
    );
    const fallback = standard || profile.mountOptions[0];
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fallback) setSelectedMountId(fallback.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  // /koszyk's "Edytuj pozycję" fallback: resolve mount/hardware/fabricGroup
  // ids from the stored LABELS once the live profile loads (see
  // ConfiguratorInitialValues' own doc comment for why plisy needs this and
  // the other two products don't). Collapses each step it resolves, same as
  // if the id had been known from the start. No-ops entirely for a fresh
  // configuration (no *Label given) or once the real id is already known.
  useEffect(() => {
    if (!profile) return;
    if (!selectedMountId && initialValues?.mountLabel) {
      const wanted = splitPlisyMountLabel(initialValues.mountLabel).mountLabel;
      const match = findPlisyMountByLabel(profile.mountOptions, wanted);
      if (match) setSelectedMountId(match.id);
    }
    if (!selectedHardwareId && initialValues?.hardwareLabel) {
      const match = profile.hardware.find((option) => option.label === initialValues.hardwareLabel);
      if (match) {
        setSelectedHardwareId(match.id);
        setStepOneChosen(true);
        setStepOneCollapsed(true);
      }
    }
    if (!selectedFabricGroupId && initialValues?.fabricGroupLabel) {
      const match =
        profile.fabricGroups.find((group) => plisyGroupMatches(group, initialValues.fabricGroupLabel)) ||
        profile.fabricGroups.find((group) => group.swatches.some((swatch) => plisySwatchMatches(swatch, initialValues.fabricLabel)));
      if (match) {
        setSelectedFabricGroupId(match.id);
        setStepTwoCollapsed(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const selectedMount = useMemo(
    () => profile?.mountOptions.find((option) => option.id === selectedMountId) || null,
    [profile, selectedMountId],
  );
  const selectedHardware = useMemo(
    () => profile?.hardware.find((option) => option.id === selectedHardwareId) || null,
    [profile, selectedHardwareId],
  );
  const bracketRequired = isPlisyMountNonInvasive(selectedMount?.id || selectedMount?.label);
  const selectedBracket = bracketRequired ? PLISY_BRACKET_COLORS.find((entry) => entry.id === selectedBracketId) || null : null;
  const bracketChosen = !bracketRequired || Boolean(selectedBracket);
  const stepBracketRef = useRef<HTMLButtonElement | null>(null);
  // Later step numbers shift by one while the bracket sub-step is showing.
  const selectedFabricGroup = useMemo(
    () => profile?.fabricGroups.find((group) => group.id === selectedFabricGroupId) || null,
    [profile, selectedFabricGroupId],
  );
  const fabricGroupChosen = Boolean(selectedFabricGroupId);

  const swatchesForGroup = selectedFabricGroup?.swatches || [];
  const selectedFabric = useMemo(
    () => swatchesForGroup.find((swatch) => swatch.id === selectedFabricId) || null,
    [swatchesForGroup, selectedFabricId],
  );
  const fabricChosen = Boolean(selectedFabric);

  // Second pass of the /koszyk label-resolution above: the fabric (swatch)
  // id lives inside whichever group that effect resolved, so it can only be
  // looked up once swatchesForGroup itself reflects that group - one render
  // later than the effect above.
  useEffect(() => {
    if (!selectedFabricId && initialValues?.fabricLabel && swatchesForGroup.length > 0) {
      const match = swatchesForGroup.find((swatch) => plisySwatchMatches(swatch, initialValues.fabricLabel));
      if (match) {
        setSelectedFabricId(match.id);
        setStepThreeCollapsed(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swatchesForGroup]);

  // Zmiana kolekcji unieważnia kolor wybrany w poprzedniej. Sprawdzamy
  // SAMO ID w próbnikach nowej kolekcji - wcześniej warunek opierał się na
  // rozwiązanym obiekcie, który po przełączeniu jest już null, więc nigdy
  // nie wchodził i zostawało id z poprzedniej kolekcji.
  useEffect(() => {
    if (!selectedFabricId) return;
    if (swatchesForGroup.length === 0) return; // profil/kolekcja jeszcze się nie wczytały
    if (swatchesForGroup.some((swatch) => swatch.id === selectedFabricId)) return;
    setSelectedFabricId("");
    setStepThreeCollapsed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFabricGroupId, swatchesForGroup, selectedFabricId]);

  const widthNum = inputToMm(width, dimensionUnit);
  const heightNum = inputToMm(height, dimensionUnit);
  const heightInRange = profile ? heightNum >= profile.heightMinMm && heightNum <= profile.heightMaxMm : false;
  // Okno szersze niż największa plisa (150 cm), ale nie szersze niż dwie:
  // dzielimy na dwie równe plisy (właściciel, 2026-10-01: "klient podaje
  // łączną szerokość i my to dzielimy - cenę obliczasz z dwóch sztuk").
  // Połowa zaokrąglona w dół do milimetra - plisa ma się zmieścić.
  const splitActive = profile
    ? widthNum > profile.widthMaxMm && widthNum <= profile.widthMaxMm * 2 && heightInRange
    : false;
  const pieceWidthMm = splitActive ? Math.floor(widthNum / 2) : widthNum;
  const dimensionsValid = profile
    ? ((widthNum >= profile.widthMinMm && widthNum <= profile.widthMaxMm) || splitActive) && heightInRange
    : false;
  const quantityNum = Math.min(CART_QTY_MAX, Math.max(1, Math.round(Number(quantity) || 1)));

  // Pozycje, które faktycznie pójdą do koszyka: zapisane rozmiary + ten
  // właśnie wpisywany (o ile poprawny). Edytowana pozycja podmienia samą
  // siebie, nigdy się nie dubluje - ta sama reguła co w handleFinalSubmit.
  // Dzięki temu klient z jednym oknem nigdy nie musi klikać "+ Dodaj
  // kolejną", a ceny przy kolekcjach dotyczą całego zestawu.
  const typedPosition: PlisyPosition | null = dimensionsValid
    ? {
        id: editingPositionId || "__typed",
        notes: positionNotes.trim() || undefined,
        wiz: positions.find((position) => position.id === editingPositionId)?.wiz,
        widthMm: pieceWidthMm,
        heightMm: heightNum,
        qty: splitActive ? quantityNum * 2 : quantityNum,
        ...(splitActive ? { splitFromMm: widthNum } : {}),
      }
    : null;
  const effectivePositions: PlisyPosition[] = editingPositionId
    ? positions.map((position) => (position.id === editingPositionId && typedPosition ? typedPosition : position))
    : typedPosition
      ? [...positions, typedPosition]
      : positions;
  const hasSizes = effectivePositions.length > 0;
  // Ugięcie profilu i dopłata dłużycowa dotyczą NAJSZERSZEGO okna zestawu,
  // nie tylko tego wpisywanego teraz - inaczej klient, który dodał 140 cm, a
  // potem wybrał DUO (niższy próg), nie zobaczyłby ostrzeżenia.
  const widestMm = effectivePositions.reduce((max, position) => Math.max(max, position.widthMm), 0);
  const sagLimitMm = plisySagWarningWidthMm(selectedFabricGroupId);
  const sagWarning = widestMm > sagLimitMm;
  const oversizeSurcharge = plisyOversizeSurcharge(widestMm);
  // Ugięcie profilu (właściciel, 2026-10-01): informacja zostaje, ale nie
  // blokuje już "Dodaj do koszyka" (29 z 50 osób wychodziło na przycisku
  // "Akceptuję"). Zamiast zgody klienta - nasze wewnętrzne potwierdzenie
  // wyświetlenia: zdarzenie sag_notice_shown w logu wizyty i flaga przy
  // pozycji w koszyku (wiersz "Ugięcie profilu" w wycenie/zamówieniu w CRM).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (dimensionsValid && remeasureHint) setRemeasureHint(null);
  }, [dimensionsValid, remeasureHint]);
  const sagTrackedRef = useRef("");
  useEffect(() => {
    if (!sagWarning) return;
    const key = `${widestMm}:${sagLimitMm}`;
    if (sagTrackedRef.current === key) return;
    sagTrackedRef.current = key;
    trackShopStep("sag_notice_shown", String(widestMm), { limit_mm: sagLimitMm, fabric_group: selectedFabricGroupId || "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sagWarning, widestMm, sagLimitMm]);
  // "60 x 120" typed while mm is on: both numbers under half the smallest
  // plisa - centimetres, almost certainly. Offer the switch instead of a
  // range nobody reads.
  const looksLikeCm = !dimensionsValid && (profile ? wygladaNaCm(widthNum, heightNum, dimensionUnit, profile) : false);
  const formatRange = (minMm: number, maxMm: number) =>
    dimensionUnit === "cm" ? `${minMm / 10}–${maxMm / 10} cm` : `${minMm}–${maxMm} mm`;
  // "15 × 120" w centymetrach (audyt 2026-10-01: 6 osób wpisało 15 cm
  // szerokości i odbiło się od zakresu): liczba za mała, ale razy 10 już
  // pasuje - pytamy "czy chodziło o 150 cm?" zamiast pokazywać sam zakres.
  // 2026-10-15: także w drugą stronę - "1200 × 1500" przy centymetrach to
  // milimetry (12 × 15 metrów nikt nie ma), więc dzielimy przez 10.
  const timesTenFix = !profile || dimensionsValid ? null : poprawkaJednostki(widthNum, heightNum, dimensionUnit, profile);
  function applyTimesTenFix() {
    if (!timesTenFix) return;
    trackShopStep("dimensions_times_ten_fix", "plisy", { from_w: widthNum, from_h: heightNum, to_w: timesTenFix.widthMm, to_h: timesTenFix.heightMm });
    setWidth(mmToInput(timesTenFix.widthMm, dimensionUnit));
    setHeight(mmToInput(timesTenFix.heightMm, dimensionUnit));
  }

  // Fired on blur, once per distinct pair - the first analytics signal
  // this step ever had for "typed something but it didn't validate".
  // Mini-okno z pytaniem o jednostkę (2026-10-15) - po wyjściu z pola, raz
  // dla danej pary liczb; podpowiedź pod polami zostaje jako zapas.
  const [unitAskOpen, setUnitAskOpen] = useState(false);
  const unitAskSeenRef = useRef<Set<string>>(new Set());
  function handleDimensionBlur() {
    if (!profile || widthNum <= 0 || heightNum <= 0) return;
    const askKey = `${dimensionUnit}:${widthNum}x${heightNum}`;
    if (!dimensionsValid && (timesTenFix || looksLikeCm) && !unitAskSeenRef.current.has(askKey)) {
      unitAskSeenRef.current.add(askKey);
      window.setTimeout(() => setUnitAskOpen(true), 80);
    }
    const key = `${widthNum}x${heightNum}:${dimensionsValid ? 1 : 0}`;
    if (key === lastTrackedDimsRef.current) return;
    lastTrackedDimsRef.current = key;
    if (dimensionsValid) {
      trackShopStep("enter_dimensions", "plisy", {
        width_mm: widthNum,
        height_mm: heightNum,
        qty: quantityNum,
        unit: dimensionUnit,
      });
    } else {
      trackShopStep("dimensions_invalid", "plisy", {
        width_mm: widthNum,
        height_mm: heightNum,
        unit: dimensionUnit,
        looks_like_cm: looksLikeCm,
      });
    }
  }
  // Cena liczy się od chwili, gdy są wymiary (właściciel, 2026-10-01: "cena
  // po wymiarach") - zanim klient wybierze kolor mechanizmu, liczymy dla
  // pierwszego koloru z cennika (tak samo jak szybka wycena na landingu).
  const pricingHardware = selectedHardware || profile?.hardware[0] || null;
  function priceForSize(
    widthMm: number,
    heightMm: number,
    qty: number,
    fabricGroupId: string,
    fabric: FabricSwatch | null,
    hardware = pricingHardware,
  ): { unit: number; total: number } | null {
    if (!profile || !hardware || !fabricGroupId) return null;
    const matrix = calcPlisyPrice(
      { ...profile, priceAdjustmentPercent: profile.priceAdjustmentPercent + priceAdjustmentPercent },
      widthMm,
      heightMm,
      hardware.id,
      fabricGroupId,
    );
    if (matrix === null) return null;
    const unit = applyPriceDeltas(matrix, [selectedMount, hardware, fabric]);
    return { unit, total: Math.round(unit * Math.max(1, qty) * 100) / 100 };
  }

  /** Cena całego zestawu w danej kolekcji - null, gdy choć jednej pozycji
   * nie da się wycenić (brak wiersza w matrycy). Tym liczone są ceny
   * pokazywane już przy kafelkach kolekcji. */
  function positionOptions(position: PlisyPosition) {
    const pick = position.wiz;
    const hardware = pick ? profile?.hardware.find((option) => option.id === pick.hardwareId) : selectedHardware;
    const group = pick ? profile?.fabricGroups.find((option) => option.id === pick.fabricGroupId) : selectedFabricGroup;
    const fabric = pick ? group?.swatches.find((option) => option.id === pick.fabricId) : selectedFabric;
    return { hardware, group, fabric };
  }

  function positionPrice(position: PlisyPosition, groupId: string, fabric: FabricSwatch | null) {
    if (!position.widthMm || !position.heightMm) return null;
    if (!position.wiz) return priceForSize(position.widthMm, position.heightMm, position.qty, groupId, fabric);
    const options = positionOptions(position);
    if (!options.hardware || !options.group || !options.fabric) return null;
    return priceForSize(position.widthMm, position.heightMm, position.qty, options.group.id, options.fabric, options.hardware);
  }

  function priceForSet(list: PlisyPosition[], fabricGroupId: string, fabric: FabricSwatch | null): number | null {
    if (list.length === 0) return null;
    let sum = 0;
    for (const position of list) {
      const price = positionPrice(position, fabricGroupId, fabric);
      if (!price) return null;
      sum += price.total;
    }
    return Math.round(sum * 100) / 100;
  }

  const collectionInfoGroup: FabricGroup | null = collectionInfoId
    ? profile?.fabricGroups.find((group) => group.id === collectionInfoId) || null
    : null;
  const favouriteSwatches = useMemo(() => {
    if (!profile || favouriteIds.length === 0) return [] as Array<{ group: FabricGroup; swatch: FabricSwatch }>;
    const out: Array<{ group: FabricGroup; swatch: FabricSwatch }> = [];
    for (const group of profile.fabricGroups) {
      for (const swatch of group.swatches) {
        if (favouriteIds.includes(swatch.id)) out.push({ group, swatch });
      }
    }
    return out;
  }, [profile, favouriteIds]);

  const typedPrice = dimensionsValid
    ? priceForSize(widthNum, heightNum, quantityNum, selectedFabricGroupId, selectedFabric)
    : null;
  const setGrandTotal = priceForSet(effectivePositions, selectedFabricGroupId, selectedFabric);
  // Every step's "Dopłata / rabat" (montaż, kolor osprzętu, kolor tkaniny)
  // lands in the charged price now, not just mount's - each is a badge on
  // its own swatch, so it has to actually be applied or the badge would be
  // advertising a cost nobody pays. Order is fixed by the business owner:
  // matrix price first, then every flat-zł delta added, then every percent
  // delta combined into one multiplier applied last - see
  // applyPriceDeltas() in shared.ts.
  const totalPrice = typedPrice ? typedPrice.total : null;
  // Cena "od" zaraz po wymiarach, zanim klient wybierze kolekcję: najtańsza
  // kolekcja dla TYCH wymiarów (te same liczby co kafelki kolekcji niżej).
  const cheapestSetPrice = useMemo(() => {
    if (!profile || effectivePositions.length === 0) return null as { total: number; groupLabel: string } | null;
    let best: { total: number; groupLabel: string } | null = null;
    for (const group of profile.fabricGroups) {
      const total = priceForSet(effectivePositions, group.id, null);
      if (total !== null && (!best || total < best.total)) best = { total, groupLabel: group.label };
    }
    return best;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, effectivePositions.map((p) => `${p.widthMm}x${p.heightMm}x${p.qty}`).join("|"), selectedMountId, pricingHardware?.id, priceAdjustmentPercent]);

  // Zmiana ilości (poza pierwszym renderem) - do logu ruchu.
  const quantityTrackedRef = useRef(quantityNum);
  useEffect(() => {
    if (quantityTrackedRef.current === quantityNum) return;
    quantityTrackedRef.current = quantityNum;
    trackShopStep("set_quantity", "plisy", { qty: quantityNum });
  }, [quantityNum]);


  // Regular price struck, SEZON20 price next to it - only while the code is
  // actually active (promo prop), so this never promises what the cart
  // won't do. Before this the panel said 147,60 and the cart 118,08 for
  // the same blind, and the ad had said 131.
  function renderPrice(amount: number) {
    const discounted = promo ? applyPromoToPrice(amount, promo) : null;
    if (discounted === null || discounted >= amount) return formatZl(amount);
    return (
      <span className="plisy-price-promo">
        <s>{formatZl(amount)}</s>
        {formatZl(discounted)}
        <small>{promoLabel(promo)}</small>
      </span>
    );
  }

  // Adds the currently-filled-in width/height/qty as one more position on
  // the set, then clears the fields so the next size can go straight in.
  // Nothing is sent to the parent/cart yet - see handleFinalSubmit.
  // While a saved position is being edited (editingPositionId, owner
  // 2026-09-17: "każdą zapisaną pozycję muszę móc edytować") the same
  // button saves the fields back into THAT row instead of appending.
  const currentPosition = (): PlisyPosition | null =>
    dimensionsValid
      ? {
          id: editingPositionId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          notes: positionNotes.trim() || undefined,
        wiz: positions.find((position) => position.id === editingPositionId)?.wiz,
        widthMm: pieceWidthMm,
          heightMm: heightNum,
          qty: splitActive ? quantityNum * 2 : quantityNum,
          ...(splitActive ? { splitFromMm: widthNum } : {}),
        }
      : null;

  /** Wybór kolekcji tkanin. Kolor tkaniny z poprzedniej kolekcji przestaje
   * obowiązywać, więc kasujemy go od razu (nie czekając na efekt), zwijamy
   * krok kolekcji i otwieramy ten, który teraz jest do uzupełnienia. */
  function pickFabricGroup(groupId: string) {
    const changed = groupId !== selectedFabricGroupId;
    setSelectedFabricGroupId(groupId);
    setStepTwoCollapsed(true);
    if (changed) {
      setSelectedFabricId("");
      setStepThreeCollapsed(false);
    }
    window.setTimeout(() => {
      scrollStepIntoView(stepThreeRef.current);
    }, 380);
  }

  /** Klient zmienia sposób montażu. Jeśli ma już wymiary, to są wymiary do
   * innego montażu (bezinwazyjny: szerokość od kreseczki do kreseczki i cała
   * wysokość skrzydła; przykręcany: światło szyby). Od 2026-10-07 znowu
   * wyraźny alert PRZED zmianą (właściciel: "musi dostać wyraźny alert, że
   * przy zmianie montażu potrzebujemy innych wymiarów") - od 01.10 wymiary
   * znikały po cichu, z samą podpowiedzią przy polach, której klient
   * stojący przy kroku montażu nie widział. Bez wymiarów zmiana od razu. */
  function handleMountChange(option: MountOption) {
    if (option.id === selectedMountId) return;
    if (positions.some((position) => position.widthMm > 0) || widthNum > 0 || heightNum > 0) {
      trackShopStep("mount_change_prompt", option.label, { positions: positions.length });
      setPendingMount(option);
      return;
    }
    applyMountChange(option);
  }

  function applyMountChange(option: MountOption) {
    trackShopStep("select_mount_type", option.label, { option_id: option.id });
    setSelectedMountId(option.id);
    const nonInvasive = isPlisyMountNonInvasive(option.id) || isPlisyMountNonInvasive(option.label);
    if (nonInvasive) {
      setStepBracketCollapsed(false);
    } else {
      setSelectedBracketId("");
    }
    if (positions.some((position) => position.widthMm > 0) || widthNum > 0 || heightNum > 0) {
      trackShopStep("mount_change_remeasure", option.label, { positions: positions.length, cleared: true });
      setPositions((previous) => previous.filter((position) => position.wiz).map((position) => ({ ...position, widthMm: 0, heightMm: 0, splitFromMm: undefined })));
      setWidth("");
      setHeight("");
      setQuantity("1");
      setEditingPositionId(null);
      setRemeasureHint(
        nonInvasive
          ? "Zmieniłeś montaż na bezinwazyjny, więc wymiary trzeba podać od nowa: szerokość mierzysz od kreseczki do kreseczki, a wysokość to całe skrzydło."
          : "Zmieniłeś montaż na przykręcany, więc wymiary trzeba podać od nowa: mierzysz w świetle szyby, od połowy uszczelki do połowy uszczelki.",
      );
      setStepDimsCollapsed(false);
      window.setTimeout(() => {
        positionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 200);
    }
  }

  function clearPositionForm() {
    setPositionNotes("");
    setWidth("");
    setHeight("");
    setQuantity("1");
    setEditingPositionId(null);
  }

  function handleAddPosition() {
    const next = currentPosition();
    if (!next) return;
    if (editingPositionId) {
      setPositions((prev) => prev.map((position) => (position.id === editingPositionId ? next : position)));
      trackShopStep("edit_position_save", "plisy", { width_mm: next.widthMm, height_mm: next.heightMm, qty: next.qty, split_from_mm: next.splitFromMm || 0 });
    } else {
      setPositions((prev) => [...prev, next]);
      trackShopStep("add_position", "plisy", { width_mm: next.widthMm, height_mm: next.heightMm, qty: next.qty, split_from_mm: next.splitFromMm || 0, positions: positions.length + 1 });
    }
    clearPositionForm();
  }

  function handleRemovePosition(id: string) {
    trackShopStep("remove_position", "plisy", { positions: Math.max(0, positions.length - 1) });
    setPositions((prev) => prev.filter((position) => position.id !== id));
    if (editingPositionId === id) clearPositionForm();
  }

  // Pulls a saved row back into the fields (in whichever unit is on) and
  // opens the size step on it; "+ Dodaj kolejną" becomes "Zapisz zmiany".
  function handleEditPosition(position: PlisyPosition) {
    setEditingPositionId(position.id);
    setPositionNotes(position.notes || "");
    setWidth(position.widthMm ? mmToInput(position.splitFromMm || position.widthMm, dimensionUnit) : "");
    setHeight(position.heightMm ? mmToInput(position.heightMm, dimensionUnit) : "");
    setQuantity(String(windowsInPosition(position)));
    setStepDimsCollapsed(false);
    trackShopStep("edit_position_open", "plisy", { width_mm: position.widthMm, height_mm: position.heightMm, qty: position.qty });
    window.setTimeout(() => {
      positionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
  }
  const positionFormRef = useRef<HTMLDivElement | null>(null);
  const unitAskModal = unitAskOpen && profile && (timesTenFix || looksLikeCm) ? (
    timesTenFix ? (
      <UnitAskModal
        title={timesTenFix.fromMm ? "Wpisujesz w milimetrach?" : "Czy chodziło o taki wymiar?"}
        detail={`Wpisane ${widthNum / 10} × ${heightNum / 10} cm ${timesTenFix.fromMm ? "to kilka metrów" : "to mniej niż najmniejsza plisa"}. Czy chodziło Ci o ${timesTenFix.widthMm / 10} × ${timesTenFix.heightMm / 10} cm?`}
        yesLabel={timesTenFix.fromMm ? "Tak, przelicz na cm" : "Tak, popraw"}
        onYes={() => {
          applyTimesTenFix();
          setUnitAskOpen(false);
        }}
        onNo={() => {
          trackShopStep("dimensions_unit_fix", "plisy", { place: "configurator", accepted: false });
          setUnitAskOpen(false);
        }}
      />
    ) : (
      <UnitAskModal
        title="Wpisujesz w centymetrach?"
        detail={`${widthNum} × ${heightNum} mm to tylko ${widthNum / 10} × ${heightNum / 10} cm - mniej niż najmniejsza plisa.`}
        yesLabel="Tak, to centymetry"
        onYes={() => {
          switchDimensionUnit("cm");
          trackShopStep("dimensions_unit_fix", "plisy", { place: "configurator", accepted: true, kinds: "cm" });
          setUnitAskOpen(false);
        }}
        onNo={() => {
          trackShopStep("dimensions_unit_fix", "plisy", { place: "configurator", accepted: false, kinds: "cm" });
          setUnitAskOpen(false);
        }}
      />
    )
  ) : null;

  // "Dodaj drugą podobną" przy przycisku koszyka (właściciel, 2026-10-15):
  // te same kolory, montaż i tkanina - klient wpisuje tylko inny wymiar.
  // Wpisany wymiar trafia do zestawu, pola wymiarów czyszczą się i dostają
  // kursor; do koszyka cały zestaw idzie potem jednym "Dodaj do koszyka".
  const [similarHint, setSimilarHint] = useState(false);
  // Chmurka po „Ustaw w konfiguratorze” z czatu: pokazuje krok, który klient musi jeszcze wybrać sam.
  const [assistantGuide, setAssistantGuide] = useState(false);
  const guideStep: "hardware" | "bracket" | "group" | "fabric" | "" = !assistantGuide
    ? ""
    : !selectedHardwareId
      ? "hardware"
      : bracketRequired && !selectedBracket
        ? "bracket"
        : !selectedFabricGroupId
          ? "group"
          : !selectedFabricId
            ? "fabric"
            : "";
  useEffect(() => {
    if (assistantGuide && guideStep === "") setAssistantGuide(false);
  }, [assistantGuide, guideStep]);
  const GUIDE_TEXT = {
    hardware: "Zostało wybrać kolor listew",
    bracket: "Zostało wybrać uchwyty",
    group: "Zostało wybrać kolekcję tkaniny",
    fabric: "Zostało wybrać kolor tkaniny",
  } as const;
  const guideBubble = (step: "hardware" | "bracket" | "group" | "fabric") =>
    guideStep === step ? (
      <div id="plisy-assistant-guide" className="plisy-assistant-guide" role="status">
        {GUIDE_TEXT[step]}
      </div>
    ) : null;
  function handleAddSimilar() {
    if (!canFinalSubmit) return;
    if (currentPosition()) handleAddPosition();
    setEditingPositionId(null);
    setStepDimsCollapsed(false);
    setSimilarHint(true);
    trackShopStep("add_similar", "plisy", { positions: effectivePositions.length });
    window.setTimeout(() => {
      positionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      positionFormRef.current?.querySelector<HTMLInputElement>("input[data-dim-input], input[type='number'], input")?.focus({ preventScroll: true });
    }, 180);
  }


  // A customer who only ever wants one size never has to touch "+ Dodaj
  // kolejną" at all - the button is enabled off the currently-filled-in
  // form too, and a valid one still sitting in the fields gets folded into
  // the set right before it's sent, so nothing typed-but-not-yet-added is
  // silently dropped.
  const canFinalSubmit =
    bracketChosen && fabricChosen && hasSizes && setGrandTotal !== null && (!editingPositionId || dimensionsValid);

  // Pasek „Dodaj do koszyka” przyklejony do dołu ekranu na telefonie
  // (Analityczka strony Agencji AI, 1.11.2026 - AGN-439/444/448: 36 sesji
  // tygodniowo miało cenę i komplet opcji, a nie kliknęło przycisku; 88 %
  // ruchu to telefony, gdzie przycisk bywa pod ekranem). Tylko na stronie
  // produktu, gdy zestaw da się wysłać, a właściwy przycisk jest poza
  // ekranem; znika przy aktywnym polu wpisywania (otwarta klawiatura).
  // Nie zmienia cen ani logiki rabatu - wywołuje ten sam handleFinalSubmit.
  const finalSubmitRef = useRef<HTMLButtonElement | null>(null);
  const [finalSubmitInView, setFinalSubmitInView] = useState(true);
  const [typingInField, setTypingInField] = useState(false);
  const stickyCtaEligible = Boolean(onAddVariant) && !isCartEdit && canFinalSubmit;
  useEffect(() => {
    if (!stickyCtaEligible) return;
    const node = finalSubmitRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setFinalSubmitInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setFinalSubmitInView(entry.isIntersecting);
      },
      { threshold: 0.2 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [stickyCtaEligible]);
  useEffect(() => {
    if (!stickyCtaEligible || typeof document === "undefined") return;
    const isField = (target: EventTarget | Element | null) =>
      target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    const onFocusIn = (event: FocusEvent) => {
      if (isField(event.target)) setTypingInField(true);
    };
    const onFocusOut = () => {
      window.setTimeout(() => setTypingInField(isField(document.activeElement)), 60);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    setTypingInField(isField(document.activeElement));
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [stickyCtaEligible]);
  // Jedno zdanie o CAŁY DOM z progów z CRM (zapas: QTY_PROMO.tiers) - pod
  // ceną zestawu i w pasku mobilnym; znika, gdy klient już ma najwyższy próg.
  const bundleRules = useBundleDiscountRules();
  const plisyPromoTiers = (bundleRules.plisy?.tiers?.length ? bundleRules.plisy.tiers : QTY_PROMO.tiers)
    .map((tier) => ({ fromQty: tier.fromQty, percent: tier.percent }))
    .sort((a, b) => a.fromQty - b.fromQty);
  const plisyUnitsInSet = effectivePositions.reduce((sum, position) => sum + position.qty, 0);
  const plisyTopTier = plisyPromoTiers.length ? plisyPromoTiers[plisyPromoTiers.length - 1] : null;
  const plisyPromoLine = plisyPromoTiers.length
    ? `${QTY_PROMO.name}: ${plisyPromoTiers
        .map((tier, index) => {
          const last = index === plisyPromoTiers.length - 1;
          const noun = tier.fromQty >= 2 && tier.fromQty <= 4 ? "produkty" : "produktów";
          return `${tier.fromQty} ${last ? "i więcej" : noun} -${tier.percent} %`;
        })
        .join(", ")} na całe zamówienie`
    : "";
  const showPlisyPromoLine = Boolean(plisyPromoLine) && (!plisyTopTier || plisyUnitsInSet < plisyTopTier.fromQty);
  const stickyCtaVisible = stickyCtaEligible && !finalSubmitInView && !typingInField;
  // Jeden element przy dolnej krawędzi naraz: gdy pasek jest widoczny, dok
  // koszyka („W koszyku 3 pozycje · Przejdź do koszyka”) ustępuje (CSS po
  // klasie na body) i wraca od razu, gdy pasek znika.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.classList.toggle("has-plisy-sticky-cta", stickyCtaVisible);
    return () => document.body.classList.remove("has-plisy-sticky-cta");
  }, [stickyCtaVisible]);

  // Stan formularza dla analityki "na czym stanął" (lib/configurator-state):
  // heartbeat i page_exit niosą, które kroki gotowe, czego brakuje i czy
  // "Dodaj do koszyka" było aktywne.
  useEffect(() => {
    const done: string[] = [];
    const missing: string[] = [];
    (hasSizes ? done : missing).push("wymiary");
    (selectedMount ? done : missing).push("montaż");
    (selectedHardware ? done : missing).push("kolor profili");
    if (bracketRequired) (selectedBracket ? done : missing).push("kolor uchwytów");
    (selectedFabricGroup ? done : missing).push("kolekcja");
    (selectedFabric ? done : missing).push("tkanina");
    const hasDims = widthNum > 0 || heightNum > 0;
    const blockedReason = hasDims && !dimensionsValid && positions.length === 0 ? "wymiary poza zakresem" : "";
    reportConfiguratorState({
      product: "plisy",
      done,
      missing,
      blocked_reason: blockedReason,
      cta_enabled: canFinalSubmit,
      price: setGrandTotal,
      positions: effectivePositions.length,
      qty: quantityNum,
      width_mm: widthNum,
      height_mm: heightNum,
      unit: dimensionUnit,
      product_label: profile?.productName || "Plisy na wymiar",
      hardware_label: selectedHardware?.label || "",
      fabric_label: selectedFabricGroup && selectedFabric ? `${selectedFabricGroup.label} — ${selectedFabric.label}` : "",
      display_price: setGrandTotal ?? cheapestSetPrice?.total ?? null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMount, bracketRequired, selectedBracket, selectedHardware, selectedFabricGroup, selectedFabric, hasSizes, effectivePositions.length, widthNum, heightNum, canFinalSubmit, setGrandTotal, cheapestSetPrice, quantityNum, dimensionUnit]);

  // Mądry asystent (lib/assistant.ts): „Wstaw do konfiguratora” z czatu (tkanina i mechanizm
  // z doradcy kolorów), odpowiedź na dymek o montażu, poradnik pomiaru, „dodaj kolejne okno”.
  // Wybór przyniesiony z innej strony czeka w sessionStorage do załadowania profilu.
  const applyFromAssistant = (apply: AssistantApply) => {
    if (!profile) return;
    if (apply.widthMm && apply.heightMm) {
      // Karta podsumowania z czatu: montaż i wymiar razem - bez pytania „zmieniasz montaż, zmierz od nowa”,
      // bo wymiar był ustalony w rozmowie właśnie dla tego montażu.
      if (apply.mount) {
        const wantNonInvasive = apply.mount === "nieinwazyjny";
        const option = profile.mountOptions.find(
          (entry) => (isPlisyMountNonInvasive(entry.id) || isPlisyMountNonInvasive(entry.label)) === wantNonInvasive,
        );
        if (option && option.id !== selectedMountId) {
          trackShopStep("select_mount_type", option.label, { option_id: option.id, source: "assistant" });
          setSelectedMountId(option.id);
          if (wantNonInvasive) setStepBracketCollapsed(false);
          else setSelectedBracketId("");
        }
      }
      setPositions([]);
      setEditingPositionId(null);
      setWidth(mmToInput(apply.widthMm, dimensionUnit));
      setHeight(mmToInput(apply.heightMm, dimensionUnit));
      setQuantity(String(Math.max(1, apply.qty || 1)));
      setRemeasureHint(null);
      setStepMountCollapsed(true);
      setStepDimsCollapsed(true);
      trackShopStep("assistant_fill_dimensions", `${apply.widthMm}x${apply.heightMm}`, { source: "assistant" });
    } else if (apply.mount) {
      const wantNonInvasive = apply.mount === "nieinwazyjny";
      const option = profile.mountOptions.find(
        (entry) => (isPlisyMountNonInvasive(entry.id) || isPlisyMountNonInvasive(entry.label)) === wantNonInvasive,
      );
      if (option && option.id !== selectedMountId) handleMountChange(option);
    }
    if (apply.hardwareId && profile.hardware.some((entry) => entry.id === apply.hardwareId)) {
      setSelectedHardwareId(apply.hardwareId);
      setStepOneChosen(true);
      setStepOneCollapsed(true);
    }
    if (apply.fabricGroupId && !apply.fabricId) {
      const group = profile.fabricGroups.find((entry) => entry.id === apply.fabricGroupId);
      if (group) {
        trackShopStep("select_fabric_group", group.label, { option_id: group.id, source: "assistant" });
        setSelectedFabricGroupId(group.id);
        setStepTwoCollapsed(true);
        if (!group.swatches.some((swatch) => swatch.id === selectedFabricId)) setSelectedFabricId("");
        setStepThreeCollapsed(false);
      }
    }
    if (apply.guide) {
      setAssistantGuide(true);
      window.setTimeout(() => {
        // block start + scroll-margin-top (assistant.css): chmurka nie chowa się pod przyklejonym nagłówkiem.
        document.getElementById("plisy-assistant-guide")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 450);
    }
    if (apply.fabricId) {
      const group = profile.fabricGroups.find((entry) =>
        apply.fabricGroupId ? entry.id === apply.fabricGroupId : entry.swatches.some((swatch) => swatch.id === apply.fabricId),
      );
      const swatch = group?.swatches.find((entry) => entry.id === apply.fabricId);
      if (group && swatch) {
        trackShopStep("select_fabric_color", swatch.label, { option_id: swatch.id, source: "assistant" });
        setSelectedFabricGroupId(group.id);
        setSelectedFabricId(swatch.id);
        setStepTwoCollapsed(true);
        setStepThreeCollapsed(true);
      }
    }
    if (apply.measureGuide) setMeasureGuideOpen(true);
    if (apply.focusDimensions) {
      setStepDimsCollapsed(false);
      window.setTimeout(() => {
        positionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        positionFormRef.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
      }, 120);
    }
  };
  const applyFromAssistantRef = useRef(applyFromAssistant);
  applyFromAssistantRef.current = applyFromAssistant;
  useEffect(() => {
    const onApply = (event: Event) => applyFromAssistantRef.current((event as CustomEvent<AssistantApply>).detail || {});
    window.addEventListener(ASSISTANT_APPLY_EVENT, onApply);
    return () => window.removeEventListener(ASSISTANT_APPLY_EVENT, onApply);
  }, []);
  useEffect(() => {
    if (!profile) return;
    const pending = takePendingAssistantApply("plisy");
    if (pending) window.setTimeout(() => applyFromAssistantRef.current(pending), 300);
  }, [profile]);
  useEffect(() => () => clearConfiguratorState("plisy"), []);

  function handleFinalSubmit() {
    if (!canFinalSubmit) return;
    // A row mid-edit goes in with the edited values when they validate,
    // and as it was saved when they don't - never twice, never dropped.
    const finalPositions = effectivePositions;
    if (finalPositions.length === 0) return;

    const base = {
      mountId: selectedMount?.id || "",
      mountLabel: joinPlisyMountLabel(plisyMountLabel(selectedMount), selectedBracket?.label),
      bracketColorId: selectedBracket?.id || "",
      bracketColorLabel: selectedBracket?.label || "",
      hardwareId: selectedHardware?.id || "",
      hardwareLabel: selectedHardware?.label || "",
      fabricGroupId: selectedFabricGroup?.id || "",
      fabricGroupLabel: selectedFabricGroup?.label || "",
      fabricId: selectedFabric?.id || "",
      fabricLabel: selectedFabric?.label || "",
      fabricColor: selectedFabric?.color || "",
      hardwareColor: selectedHardware?.color || "",
    };

    // Every earlier position goes in quietly (onAddVariant); only the last
    // one goes through onSubmit, so the parent's "Dodano do koszyka!"
    // takeover fires exactly once, after the whole set is in the cart.
    finalPositions.forEach((position, index) => {
      const price = positionPrice(position, selectedFabricGroupId, selectedFabric);
      if (!price) return;
      const options = positionOptions(position);
      const rowSagLimit = plisySagWarningWidthMm(options.group?.id || selectedFabricGroupId);
      const result: ConfiguratorResult = {
        ...base,
        hardwareId: options.hardware?.id || base.hardwareId,
        hardwareLabel: options.hardware?.label || base.hardwareLabel,
        hardwareColor: options.hardware?.color || base.hardwareColor,
        fabricGroupId: options.group?.id || base.fabricGroupId,
        fabricGroupLabel: options.group?.label || base.fabricGroupLabel,
        fabricId: options.fabric?.id || base.fabricId,
        fabricLabel: options.fabric?.label || base.fabricLabel,
        fabricColor: options.fabric?.color || base.fabricColor,
        widthMm: position.widthMm,
        heightMm: position.heightMm,
        qty: position.qty,
        unitPrice: price.unit,
        totalPrice: price.total,
        oversizeSurchargeAmount: plisyOversizeSurcharge(position.widthMm),
        splitFromWidthMm: position.splitFromMm,
        notes: position.notes,
        sagNoticeShown: position.widthMm > rowSagLimit,
        sagLimitMm: rowSagLimit,
      };
      if (index < finalPositions.length - 1 && onAddVariant) {
        onAddVariant(result);
      } else {
        onSubmit(result);
      }
    });
  }

  if (loadState === "loading") {
    return (
      <>
        <header>
          <strong>Konfigurator plisy</strong>
        </header>
        <p className="hero-product-config-hint">Wczytuję konfigurator…</p>
      </>
    );
  }

  if (loadState === "error" || !profile) {
    return (
      <>
        <header>
          <strong>Konfigurator plisy</strong>
        </header>
        <p className="hero-product-config-hint">
          Nie udało się wczytać konfiguratora. Odśwież stronę lub spróbuj ponownie za chwilę.
        </p>
      </>
    );
  }

  // Kolejność kroków: 24.09 właściciel cofnął "wymiary jako krok 1" (reszta
  // kroków była nielogiczna). 2026-10-01, po audycie ruchu (60% osób, które
  // wybierały kolory, nigdy nie wpisało wymiarów, więc nie zobaczyło ceny):
  // "cena po wymiarach". Montaż zostaje krokiem 1 (od niego zależy pomiar),
  // wymiary są krokiem 2, zaraz pod nimi cena - standardowa i promocyjna, z
  // "W cenie: 5 lat gwarancji i 30 dni na zwrot" - a potem kolor
  // mechanizmu, uchwyty, kolekcja i tkanina, które tę cenę tylko doprecyzowują.
  const measureMode = measureModeForMount(selectedMountId);
  const sizeSummaryText = !hasSizes
    ? ""
    : effectivePositions.length === 1
      ? `${positionSizeLabel(effectivePositions[0])} · ${effectivePositions[0].qty} szt.`
      : `${pozycjeLabel(effectivePositions.length)} · ${effectivePositions.reduce((sum, position) => sum + position.qty, 0)} szt.`;
  // Kwota, którą klient faktycznie zapłaci (po SEZON20, jeśli aktywny) i
  // ile na tym oszczędza - do bloku "Do zapłaty" i do oferty ratalnej.
  const payableGrandTotal =
    setGrandTotal !== null && promo ? applyPromoToPrice(setGrandTotal, promo) ?? setGrandTotal : setGrandTotal;
  const promoSavings =
    setGrandTotal !== null && payableGrandTotal !== null
      ? Math.round((setGrandTotal - payableGrandTotal) * 100) / 100
      : 0;
  const priceScopeLabel =
    effectivePositions.length === 1 && windowsInPosition(effectivePositions[0]) === 1 ? "za Twoje okno" : "za Twój zestaw";

  return (
    <>
      <header className="plisy-premium-heading">
        <strong>Konfigurator plisy</strong>
      </header>

      {/* KROK 1: sposób montażu.
          Tytuły kroków we wszystkich konfiguratorach (właściciel 9.11): krótki
          rzeczownik, bez „Wybierz/Dobierz/Podaj”; ten sam termin dla tej samej
          rzeczy („Rodzaj tkaniny”, „Kolor tkaniny”, „Sposób montażu”) i te same
          nazwy w podsumowaniu i w koszyku (cartItemDisplayLabels w koszyku). */}
      {profile.mountOptions.length > 0 ? (
        <section className={`hero-product-step-accordion hero-product-step-accordion--mount ${stepMountCollapsed ? "is-collapsed" : ""}`}>
          <button
            type="button"
            className="hero-product-step-head"
            onClick={() => {
              trackShopStep("configurator_step_toggle", "mount_type", { collapsed_after: !stepMountCollapsed });
              setStepMountCollapsed((prev) => !prev);
            }}
            aria-expanded={stepMountCollapsed ? "false" : "true"}
          >
            <span className="hero-product-config-step-title">
              <span className={`hero-product-step-check ${selectedMount ? "" : "is-muted"}`} aria-hidden="true">
                {selectedMount ? "✓" : "1"}
              </span>
              Sposób montażu
            </span>
            <span className="hero-product-step-head-meta">
              {selectedMount ? <strong>{plisyMountNazwa(selectedMount)}</strong> : null}
              {stepMountCollapsed ? (
                <span className="hero-product-step-head-change">Zmień</span>
              ) : (
                <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
              )}
            </span>
          </button>
          <div className="hero-product-step-body">
            <div className="plisy-mount-pick" role="group" aria-label="Sposób montażu">
              <div className="plisy-mount-pick-grid">
                {profile.mountOptions.map((option) => {
                  const isActive = option.id === selectedMountId;
                  const delta = formatPriceDeltaBadge(option.priceDelta, option.priceDeltaType);
                  return (
                    <div key={option.id} className={`plisy-mount-pick-cell ${isActive ? "is-active" : ""}`}>
                      <button
                        type="button"
                        className={`plisy-mount-pick-option ${isActive ? "is-active" : ""}`}
                        aria-pressed={isActive}
                        onClick={() => handleMountChange(option)}
                      >
                        <span
                          className="plisy-mount-pick-thumb"
                          aria-hidden="true"
                          style={
                            option.imageUrl
                              ? { backgroundImage: `url(${optimizeImageUrl(option.imageUrl, 256)})` }
                              : { backgroundImage: "linear-gradient(135deg, #E2E8F0 0%, #C8D0DA 100%)" }
                          }
                        />
                        <span className="plisy-mount-pick-text">
                          <strong>{plisyMountNazwa(option)}</strong>
                          <span>{plisyMountShortNote(option)}</span>
                        </span>
                        {isActive ? <span className="hardware-selected-badge" aria-hidden="true">✓</span> : null}
                        {/* Dopłata przy dolnej krawędzi kafelka, nie u góry:
                            u góry wisiała nad kafelkiem i nie było wiadomo,
                            czego dotyczy (właściciel, 2026-09-24). */}
                        {delta ? <span className="plisy-mount-pick-delta">{delta}</span> : null}
                      </button>
                      {option.imageUrl ? (
                        <button
                          type="button"
                          className="config-option-zoom"
                          aria-label={`Powiększ: ${plisyMountNazwa(option)}`}
                          onClick={() => openZoom({ title: plisyMountNazwa(option), urls: [option.imageUrl], index: 0 })}
                        >
                          🔍
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
            {bracketRequired ? <PlisyNonInvasiveRules /> : null}
          </div>
        </section>
      ) : null}

      {/* KROK 3: kolor mechanizmu */}
      {/* Alert zmiany montażu - na najwyższym poziomie, bo montaż można zmienić
          na każdym etapie (wcześniej siedział w gałęzi po wyborze koloru). */}
      {pendingMount && typeof document !== "undefined"
        ? (() => {
            const toNonInvasive = isPlisyMountNonInvasive(pendingMount.id) || isPlisyMountNonInvasive(pendingMount.label);
            const cancel = () => {
              trackShopStep("mount_change_cancel", pendingMount.label, { positions: positions.length });
              setPendingMount(null);
            };
            return createPortal(
              <div className="instruction-modal plisy-mount-alert" role="alertdialog" aria-modal="true" aria-labelledby="plisy-mount-alert-title" onClick={cancel}>
                <div className="instruction-modal-shell plisy-mount-alert-shell" onClick={(event) => event.stopPropagation()}>
                  <span className="plisy-mount-alert-icon" aria-hidden="true">!</span>
                  <h3 id="plisy-mount-alert-title">Inny montaż = inne wymiary</h3>
                  <p>
                    Wpisane wymiary są do montażu <strong>{selectedMount ? plisyMountNazwa(selectedMount) : "poprzedniego"}</strong>.
                    Przy montażu <strong>{plisyMountNazwa(pendingMount)}</strong> okno mierzy się inaczej:
                  </p>
                  <p className="plisy-mount-alert-how">
                    {toNonInvasive
                      ? "szerokość od kreseczki do kreseczki na skrzydle, a wysokość to całe skrzydło."
                      : "w świetle szyby, od połowy uszczelki do połowy uszczelki."}
                  </p>
                  <p>
                    Po zmianie usuniemy wpisane wymiary
                    {positions.length === 2 ? " obu okien" : positions.length > 2 ? ` wszystkich ${positions.length} okien` : ""} – trzeba je
                    zmierzyć i wpisać od nowa.
                  </p>
                  {/* Instrukcja pomiaru pod NOWY montaż od razu w alercie
                      (właściciel, 07.10) - nie trzeba jej szukać po zmianie. */}
                  {toNonInvasive ? <PlisyNonInvasiveRules compact /> : null}
                  <div className="plisy-mount-alert-guide">
                    <PlisyMeasureGuide fixedMode={toNonInvasive ? "bezinwazyjny" : "standard"} startDelayMs={500} unit={dimensionUnit} />
                  </div>
                  <div className="plisy-mount-alert-actions">
                    <button
                      type="button"
                      className="plisy-mount-alert-confirm"
                      onClick={() => {
                        trackShopStep("mount_change_confirm", pendingMount.label, { positions: positions.length });
                        const option = pendingMount;
                        setPendingMount(null);
                        applyMountChange(option);
                      }}
                    >
                      Zmieniam montaż, wpiszę nowe wymiary
                    </button>
                    <button type="button" className="plisy-mount-alert-cancel" onClick={cancel}>
                      Zostaję przy obecnym montażu
                    </button>
                  </div>
                </div>
              </div>,
              document.body,
            );
          })()
        : null}

      {guideBubble("hardware")}
      <section className={`hero-product-step-accordion hero-product-step-accordion--hardware-color ${stepOneCollapsed ? "is-collapsed" : ""}`}>
        <button
          type="button"
          ref={stepOneRef}
          className="hero-product-step-head"
          onClick={() => {
            trackShopStep("configurator_step_toggle", "hardware_color", { collapsed_after: !stepOneCollapsed });
            setStepOneCollapsed((prev) => !prev);
          }}
          aria-expanded={stepOneCollapsed ? "false" : "true"}
        >
          <span className="hero-product-config-step-title hero-product-config-step-title--muted">
            <span className={`hero-product-step-check ${selectedHardware ? "" : "is-muted"}`} aria-hidden="true">
              {selectedHardware ? "✓" : "2"}
            </span>
            Kolor listew
          </span>
          <span className="hero-product-step-head-meta">
            {selectedHardware && stepOneCollapsed ? (
              <span
                className="hero-product-step-head-swatch"
                style={buildPlisyHardwareSwatchStyle(selectedHardware.imageUrl, selectedHardware.color)}
                aria-hidden="true"
              />
            ) : null}
            {selectedHardware ? <strong>{selectedHardware.label}</strong> : null}
            {stepOneCollapsed ? (
              <span className="hero-product-step-head-change">Zmień</span>
            ) : (
              <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
            )}
          </span>
        </button>
        <div className="hero-product-step-body">
          {/* Na tym kroku stawało najwięcej osób zaraz po cenie (audyt 1-7.10)
              - wybór był bez żadnej wskazówki. */}
          <p className="hero-product-config-hint">Wybierz kolor najbliższy ramie okna – listwy plisy zleją się wtedy z oknem.</p>
          <div className="hardware-grid hardware-grid--visual hero-product-hardware-grid hero-product-hardware-color-grid">
            {profile.hardware.map((option, index) => {
              const isActive = option.id === selectedHardwareId;
              const isLastSolo = profile.hardware.length % 3 === 1 && index === profile.hardware.length - 1;
              return (
                <div key={option.id} className={`hardware-card ${isActive ? "is-active" : ""} ${isLastSolo ? "is-last-solo" : ""}`}>
                  <button
                    type="button"
                    className="hardware-card-main"
                    onClick={() => {
                      trackShopStep("select_hardware_color", option.label, { option_id: option.id });
                      setSelectedHardwareId(option.id);
                      setStepOneCollapsed(true);
                      if (!stepOneChosen) setStepOneChosen(true);
                      window.setTimeout(() => {
                        scrollStepIntoView(bracketRequired && !selectedBracketId ? stepBracketRef.current : stepTwoRef.current);
                      }, 380);
                    }}
                  >
                    <span
                      className="hardware-card-image"
                      style={buildPlisyHardwareSwatchStyle(option.imageUrl, option.color)}
                    />
                    {isActive ? <span className="hardware-selected-badge" aria-hidden="true">✓</span> : null}
                    <span className="hardware-card-footer">
                      <span className="hardware-dot" style={{ background: option.color }} />
                      <strong>{option.label}</strong>
                    </span>
                  </button>
                  {option.imageUrl ? (
                    <button
                      type="button"
                      className="config-option-zoom"
                      aria-label={`Powiększ: ${option.label}`}
                      onClick={() => openZoom({ title: option.label, urls: [option.imageUrl], index: 0 })}
                    >
                      🔍
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* KROK 4: kolor uchwytów - tylko montaż bezinwazyjny */}
      {selectedHardwareId && bracketRequired ? guideBubble("bracket") : null}
      {selectedHardwareId && bracketRequired ? (
        <section className={`hero-product-step-accordion hero-product-step-accordion--bracket ${stepBracketCollapsed ? "is-collapsed" : ""}`}>
          <button
            type="button"
            ref={stepBracketRef}
            className="hero-product-step-head"
            onClick={() => {
              trackShopStep("configurator_step_toggle", "bracket_color", { collapsed_after: !stepBracketCollapsed });
              setStepBracketCollapsed((prev) => !prev);
            }}
            aria-expanded={stepBracketCollapsed ? "false" : "true"}
          >
            <span className="hero-product-config-step-title hero-product-config-step-title--muted">
              <span className={`hero-product-step-check ${selectedBracket ? "" : "is-muted"}`} aria-hidden="true">
                {selectedBracket ? "✓" : "2"}
              </span>
              Kolor uchwytów
            </span>
            <span className="hero-product-step-head-meta">
              {selectedBracket && stepBracketCollapsed ? (
                <span className="hero-product-step-head-swatch" style={{ background: selectedBracket.color }} aria-hidden="true" />
              ) : null}
              {selectedBracket ? <strong>{selectedBracket.label}</strong> : null}
              {stepBracketCollapsed ? (
                <span className="hero-product-step-head-change">Zmień</span>
              ) : (
                <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
              )}
            </span>
          </button>
          <div className="hero-product-step-body">
            <p className="hero-product-config-hint">Uchwyty zakładane na skrzydło są widoczne od strony pokoju — dobierz kolor do okna.</p>
            <div className="plisy-bracket-grid">
              {PLISY_BRACKET_COLORS.map((entry) => {
                const isActive = entry.id === selectedBracketId;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`plisy-bracket-option ${isActive ? "is-active" : ""}`}
                    onClick={() => {
                      trackShopStep("select_bracket_color", entry.label, { option_id: entry.id });
                      setSelectedBracketId(entry.id);
                      setStepBracketCollapsed(true);
                      window.setTimeout(() => {
                        scrollStepIntoView(stepTwoRef.current);
                      }, 380);
                    }}
                  >
                    <span className="plisy-bracket-dot" style={{ background: entry.color }} aria-hidden="true" />
                    <strong>{entry.label}</strong>
                    {isActive ? <span className="hardware-selected-badge" aria-hidden="true">✓</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {selectedHardwareId && !bracketChosen ? (
        <p className="hero-product-config-hint">Wybierz kolor uchwytów, aby przejść do kolejnego kroku.</p>
      ) : null}

      {selectedHardwareId && bracketChosen ? (
        <>
          {/* KROK 4/5: kolekcja tkanin */}
          {guideBubble("group")}
          <section className={`hero-product-step-accordion ${stepTwoCollapsed ? "is-collapsed" : ""}`}>
            <button
              type="button"
              ref={stepTwoRef}
              className="hero-product-step-head"
              onClick={() => {
                trackShopStep("configurator_step_toggle", "fabric_group", { collapsed_after: !stepTwoCollapsed });
                setStepTwoCollapsed((prev) => !prev);
              }}
              aria-expanded={stepTwoCollapsed ? "false" : "true"}
            >
              <span className="hero-product-config-step-title hero-product-config-step-title--muted">
                <span className={`hero-product-step-check ${fabricGroupChosen ? "" : "is-muted"}`} aria-hidden="true">
                  {fabricGroupChosen ? "✓" : "3"}
                </span>
                Rodzaj tkaniny
              </span>
              <span className="hero-product-step-head-meta">
                {selectedFabricGroup ? <strong>{selectedFabricGroup.label}</strong> : null}
                {stepTwoCollapsed ? (
                  <span className="hero-product-step-head-change">Zmień</span>
                ) : (
                  <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
                )}
              </span>
            </button>
            <div
              className="hero-product-step-body"
              style={stepTwoCollapsed ? undefined : { maxHeight: "none", overflow: "visible" }}
            >
              {/* Kafelek mówi tylko to, co potrzebne do wyboru: nazwa,
                  plakietki, ile kolorów i - gdy wymiary są już znane - cena.
                  Cały opis kolekcji siedzi pod ikoną "i" (właściciel,
                  2026-09-24: "za dużo treści pod swatchami"). */}
              {hasSizes ? (
                <p className="hero-product-config-hint">Ceny policzone dla Twoich wymiarów ({sizeSummaryText}).</p>
              ) : null}
              <div className="plisy-coll-grid">
                {profile.fabricGroups.map((group) => {
                  const isActive = group.id === selectedFabricGroupId;
                  const kind = plisyCollectionKind(group);
                  const meta = plisyCollectionMeta(kind);
                  const groupTotal = priceForSet(effectivePositions, group.id, null);
                  return (
                    <div key={group.id} className={`plisy-coll-cell ${isActive ? "is-active" : ""}`}>
                      <button
                        type="button"
                        className={`hero-product-mesh-option plisy-coll-card ${isActive ? "is-active" : ""}`}
                        onClick={() => {
                          trackShopStep("select_fabric_group", group.label, { option_id: group.id });
                          pickFabricGroup(group.id);
                        }}
                      >
                        {/* Tło kafelka: cztery zdjęcia tkanin z TEJ kolekcji,
                            przenikające się płynnie (właściciel, 2026-09-24).
                            Ikona zostaje na wierzchu, a warstwa przyciemniająca
                            trzyma czytelność nazwy i plakietek. */}
                        <PlisyCollectionBackdrop group={group} />
                        <span className="plisy-coll-card-visual">
                          <PlisyCollectionVisual kind={kind} />
                        </span>
                        <span className="plisy-coll-card-body">
                          <span className="plisy-coll-card-head">
                            <strong>{przeznaczenieKolekcji(group) || group.label}</strong>
                            {przeznaczenieKolekcji(group) ? <small className="plisy-coll-card-nazwa">{group.label}</small> : null}
                            <span className="plisy-coll-card-badges">
                              {meta.badges.map((badge) => (
                                <span key={badge} className={`plisy-coll-card-badge ${badge === "Zaciemnia" ? "is-dark" : badge === "Termo" ? "is-thermo" : badge === "Plaster miodu" ? "is-structure" : ""}`}>
                                  {badge}
                                </span>
                              ))}
                            </span>
                          </span>
                          <span className="plisy-coll-card-meta">
                            {group.swatches.length ? (
                              <span className="plisy-coll-card-count">{plisyColorCountLabel(group.swatches.length)}</span>
                            ) : null}
                            {groupTotal !== null ? (
                              <span className="plisy-coll-card-price">
                                {renderPrice(groupTotal)}
                                <em>{priceScopeLabel}</em>
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="plisy-coll-card-info"
                        aria-label={`Informacje o kolekcji ${group.label}`}
                        title="Co to za kolekcja?"
                        onClick={(event) => {
                          event.stopPropagation();
                          trackShopStep("fabric_group_info", group.label, { option_id: group.id });
                          setCollectionInfoId(group.id);
                        }}
                      >
                        i
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {collectionInfoGroup && typeof document !== "undefined"
            ? createPortal(
                <div
                  className="instruction-modal instruction-modal--collection"
                  role="dialog"
                  aria-modal="true"
                  aria-label={`Kolekcja ${collectionInfoGroup.label}`}
                  onClick={() => setCollectionInfoId("")}
                >
                  <div className="instruction-modal-shell instruction-modal-shell--collection" onClick={(event) => event.stopPropagation()}>
                    <button type="button" className="instruction-modal-close" aria-label="Zamknij" onClick={() => setCollectionInfoId("")}>
                      ×
                    </button>
                    <div className="plisy-coll-modal-head">
                      <span className="plisy-coll-card-visual">
                        <PlisyCollectionVisual kind={plisyCollectionKind(collectionInfoGroup)} />
                      </span>
                      <div>
                        <h3>{collectionInfoGroup.label}</h3>
                        <span className="plisy-coll-card-badges">
                          {plisyCollectionMeta(plisyCollectionKind(collectionInfoGroup)).badges.map((badge) => (
                            <span key={badge} className={`plisy-coll-card-badge ${badge === "Zaciemnia" ? "is-dark" : badge === "Termo" ? "is-thermo" : badge === "Plaster miodu" ? "is-structure" : ""}`}>
                              {badge}
                            </span>
                          ))}
                        </span>
                      </div>
                    </div>
                    <p>{plisyCollectionMeta(plisyCollectionKind(collectionInfoGroup)).light}</p>
                    {collectionInfoGroup.note ? <p>{collectionInfoGroup.note}</p> : null}
                    <p className="plisy-coll-modal-count">
                      {plisyColorCountLabel(collectionInfoGroup.swatches.length)} do wyboru w tej kolekcji.
                    </p>
                    <button
                      type="button"
                      className="plisy-coll-modal-cta"
                      onClick={() => {
                        const group = collectionInfoGroup;
                        trackShopStep("select_fabric_group", group.label, { option_id: group.id, source: "info_modal" });
                        setCollectionInfoId("");
                        pickFabricGroup(group.id);
                      }}
                    >
                      Wybieram tę kolekcję
                    </button>
                  </div>
                </div>,
                document.body,
              )
            : null}

          {fabricGroupChosen ? (
            <>
              {/* KROK 5/6: kolor tkaniny */}
              {guideBubble("fabric")}
              <section className={`hero-product-step-accordion hero-product-step-accordion--fabric-color ${stepThreeCollapsed ? "is-collapsed" : ""}`}>
                <button
                  type="button"
                  ref={stepThreeRef}
                  className="hero-product-step-head"
                  onClick={() => {
                    trackShopStep("configurator_step_toggle", "fabric_color", { collapsed_after: !stepThreeCollapsed });
                    setStepThreeCollapsed((prev) => !prev);
                  }}
                  aria-expanded={stepThreeCollapsed ? "false" : "true"}
                >
                  <span className="hero-product-config-step-title hero-product-config-step-title--muted">
                    <span className={`hero-product-step-check ${fabricChosen ? "" : "is-muted"}`} aria-hidden="true">
                      {fabricChosen ? "✓" : "4"}
                    </span>
                    Kolor tkaniny
                  </span>
                  <span className="hero-product-step-head-meta">
                    {selectedFabric && stepThreeCollapsed ? (
                      <span
                        className="hero-product-step-head-swatch"
                        style={buildPlisyHardwareSwatchStyle(selectedFabric.thumbnailUrl, selectedFabric.color)}
                        aria-hidden="true"
                      />
                    ) : null}
                    {selectedFabric ? <strong>{selectedFabric.label}</strong> : null}
                    {stepThreeCollapsed ? (
                      <span className="hero-product-step-head-change">Zmień</span>
                    ) : (
                      <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
                    )}
                  </span>
                </button>
                <div className="hero-product-step-body">
                  {/* Ulubione tkaniny zaznaczone na landingu ("Którą kolekcję
                      tkanin wybrać") - tu wracają jako skrót, także wtedy, gdy
                      pochodzą z innej kolekcji (wybór przełącza kolekcję). */}
                  {favouriteSwatches.length ? (
                    <div className="plisy-fav-strip">
                      <span className="plisy-fav-strip-label">★ Twoje ulubione</span>
                      <div className="plisy-fav-strip-items">
                        {favouriteSwatches.map((entry) => (
                          <button
                            key={entry.swatch.id}
                            type="button"
                            className={`plisy-fav-chip ${entry.swatch.id === selectedFabricId ? "is-active" : ""}`}
                            title={`${entry.swatch.label} · ${entry.group.label}`}
                            onClick={() => {
                              trackShopStep("select_fabric_color", entry.swatch.label, { option_id: entry.swatch.id, source: "favourites" });
                              if (entry.group.id !== selectedFabricGroupId) setSelectedFabricGroupId(entry.group.id);
                              setSelectedFabricId(entry.swatch.id);
                              setStepThreeCollapsed(true);
                              setStepTwoCollapsed(true);
                              window.setTimeout(() => {
                                setStepDimsCollapsed(false);
                          scrollStepIntoView(positionFormRef.current || stepFourRef.current);
                              }, 380);
                            }}
                          >
                            <span
                              className="plisy-fav-chip-swatch"
                              style={buildPlisyHardwareSwatchStyle(entry.swatch.thumbnailUrl, entry.swatch.color)}
                              aria-hidden="true"
                            />
                            <span>{entry.swatch.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {swatchesForGroup.length ? (
                    <div className="plisy-fabric-tools">
                      <button
                        type="button"
                        className="plisy-fabric-gallery-cta"
                        onClick={() => {
                          const at = Math.max(0, swatchesForGroup.findIndex((swatch) => swatch.id === selectedFabricId));
                          setFabricGalleryIndex(at);
                          trackShopStep("fabric_gallery_open", selectedFabricGroup?.label || "", { source: "cta" });
                        }}
                      >
                        🔍 Zobacz duże zdjęcia tkanin
                      </button>
                      <WizButton zrodlo="konfigurator-tkanina" variant="link" tkanina={selectedFabricId || undefined} listwa={selectedHardwareId || undefined} />
                      {samplesEnabled ? (
                        <a
                          className="plisy-fabric-gallery-cta"
                          href={`/probki?t=${encodeURIComponent(
                            [
                              ...(selectedFabricId ? [`${selectedFabricGroupId}.${selectedFabricId}`] : []),
                              ...favouriteSwatches.map((entry) => `${entry.group.id}.${entry.swatch.id}`),
                            ]
                              .filter((v, i, all) => all.indexOf(v) === i)
                              .slice(0, 5)
                              .join(","),
                          )}`}
                          onClick={() => trackShopStep("samples_entry", selectedFabricGroup?.label || "", { source: "configurator" })}
                        >
                          🧵 Zamów bezpłatne próbki
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="hero-product-mesh-grid hero-product-mesh-grid--visual">
                    {swatchesForGroup.map((swatch, swatchIndex) => {
                      const isActive = swatch.id === selectedFabricId;
                      return (
                        <div key={swatch.id} className="plisy-swatch-cell">
                          <button
                            type="button"
                            className={`hero-product-mesh-option hero-product-mesh-option--visual ${isActive ? "is-active" : ""}`}
                            title={swatch.label}
                            onClick={() => {
                              trackShopStep("select_fabric_color", swatch.label, { option_id: swatch.id });
                              setSelectedFabricId(swatch.id);
                              setStepThreeCollapsed(true);
                              window.setTimeout(() => {
                                setStepDimsCollapsed(false);
                          scrollStepIntoView(positionFormRef.current || stepFourRef.current);
                              }, 380);
                            }}
                          >
                            <span
                              className="hero-product-mesh-option-image"
                              style={buildPlisyHardwareSwatchStyle(swatch.thumbnailUrl, swatch.color)}
                            />
                            <strong>{swatch.label}</strong>
                            {/* Plakietki tkaniny (właściciel 24.11.2026): melanże = tkanina premium z dopłatą,
                                tkaniny z wyprzedaży = „Do wyczerpania zapasów” (CRM ukrywa je po wyczerpaniu). */}
                            {swatch.priceDelta > 0 && swatch.priceDeltaType === "percent" ? (
                              <span className="plisy-swatch-tag is-premium">Premium {formatPriceDeltaBadge(swatch.priceDelta, swatch.priceDeltaType)}</span>
                            ) : null}
                            {swatch.badge ? <span className="plisy-swatch-tag is-sale">{swatch.badge}</span> : null}
                          </button>
                          <button
                            type="button"
                            className={`plisy-swatch-fav ${isFavouriteSwatch(swatch.id) ? "is-on" : ""}`}
                            aria-label={isFavouriteSwatch(swatch.id) ? `Usuń ${swatch.label} z ulubionych` : `Dodaj ${swatch.label} do ulubionych`}
                            aria-pressed={isFavouriteSwatch(swatch.id)}
                            title={isFavouriteSwatch(swatch.id) ? "W ulubionych" : "Dodaj do ulubionych"}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleFavouriteSwatch(swatch.id);
                              trackShopStep("fabric_favourite", swatch.label, {
                                option_id: swatch.id,
                                on: !isFavouriteSwatch(swatch.id),
                                source: "configurator",
                              });
                            }}
                          >
                            ♥
                          </button>
                          <button
                            type="button"
                            className="plisy-swatch-zoom"
                            aria-label={`Powiększ ${swatch.label}`}
                            title="Powiększ"
                            onClick={(event) => {
                              event.stopPropagation();
                              setFabricGalleryIndex(swatchIndex);
                              trackShopStep("fabric_gallery_open", swatch.label, { source: "swatch", option_id: swatch.id });
                            }}
                          >
                            🔍
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {fabricGalleryIndex !== null && swatchesForGroup.length ? (
                    <PlisyFabricGallery
                      swatches={swatchesForGroup}
                      index={Math.min(fabricGalleryIndex, swatchesForGroup.length - 1)}
                      collectionLabel={selectedFabricGroup?.label || "Tkaniny"}
                      selectedId={selectedFabricId}
                      onIndexChange={setFabricGalleryIndex}
                      onClose={() => setFabricGalleryIndex(null)}
                      onPick={(swatch) => {
                        trackShopStep("select_fabric_color", swatch.label, { option_id: swatch.id, source: "gallery" });
                        setSelectedFabricId(swatch.id);
                        setFabricGalleryIndex(null);
                        setStepThreeCollapsed(true);
                        window.setTimeout(() => {
                          setStepDimsCollapsed(false);
                          scrollStepIntoView(positionFormRef.current || stepFourRef.current);
                        }, 380);
                      }}
                    />
                  ) : null}
                </div>
              </section>

              {fabricChosen ? (<>
              {/* Krok 5: wymiary poszczególnych plis */}
      <section
        className={`hero-product-step-accordion hero-product-step-accordion--dimensions ${stepDimsCollapsed ? "is-collapsed" : ""}`}
      >
        <button
          type="button"
          className="hero-product-step-head"
          onClick={() => {
            trackShopStep("configurator_step_toggle", "dimensions", { collapsed_after: !stepDimsCollapsed });
            setStepDimsCollapsed((prev) => !prev);
          }}
          aria-expanded={stepDimsCollapsed ? "false" : "true"}
        >
          <span className="hero-product-config-step-title hero-product-config-step-title--muted">
            <span className={`hero-product-step-check ${hasSizes ? "" : "is-muted"}`} aria-hidden="true">
              {hasSizes ? "✓" : "5"}
            </span>
            Wymiary i ilość
          </span>
          <span className="hero-product-step-head-meta">
            {sizeSummaryText ? <strong>{sizeSummaryText}</strong> : null}
            {stepDimsCollapsed ? (
              <span className="hero-product-step-head-change">Zmień</span>
            ) : (
              <span className="hero-product-step-head-chevron" aria-hidden="true">▴</span>
            )}
          </span>
        </button>
        <div
          className="hero-product-step-body"
          style={stepDimsCollapsed ? undefined : { maxHeight: "none", overflow: "visible" }}
        >
          <div className={`plisy-position-form ${editingPositionId ? "is-editing" : ""}`} ref={positionFormRef}>
            {editingPositionId ? (
              <p className="plisy-position-editing">
                Edytujesz pozycję {positions.findIndex((position) => position.id === editingPositionId) + 1} z zestawu.
                <button type="button" onClick={clearPositionForm}>
                  Anuluj
                </button>
              </p>
            ) : null}
            {/* Bez ściany tekstu: same pola i przycisk do
                instrukcji w modalu (właściciel, 2026-09-24). */}
            <div className="plisy-dimensions-tools">
              <div className="hero-product-unit-toggle" role="group" aria-label="Jednostka wymiarów">
                <button
                  type="button"
                  className={dimensionUnit === "cm" ? "is-active" : ""}
                  aria-pressed={dimensionUnit === "cm"}
                  onClick={() => switchDimensionUnit("cm")}
                >
                  cm
                </button>
                <button
                  type="button"
                  className={dimensionUnit === "mm" ? "is-active" : ""}
                  aria-pressed={dimensionUnit === "mm"}
                  onClick={() => switchDimensionUnit("mm")}
                >
                  mm
                </button>
              </div>
              <button
                type="button"
                className="plisy-measure-link plisy-measure-link--cta"
                onClick={() => {
                  setMeasureGuideOpen(true);
                  trackShopStep("configurator_measure_guide", "open", { mount: measureMode });
                }}
              >
                📐 Jak mierzyć?
              </button>
            </div>
            {measureGuideOpen && typeof document !== "undefined"
              ? createPortal(
                  <div
                    className="instruction-modal instruction-modal--measure"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Jak mierzyć plisę"
                    onClick={() => setMeasureGuideOpen(false)}
                  >
                    <div className="instruction-modal-shell instruction-modal-shell--measure" onClick={(event) => event.stopPropagation()}>
                      <button type="button" className="instruction-modal-close" aria-label="Zamknij instrukcję" onClick={() => setMeasureGuideOpen(false)}>
                        ×
                      </button>
                      <h3>Jak zmierzyć okno pod plisę</h3>
                      <PlisyMeasureGuide fixedMode={measureMode} startDelayMs={700} unit={dimensionUnit} />
                      {/* Okno bywa w drugim pokoju albo mierzy
                          ktoś inny - stąd wysyłka samej
                          instrukcji (właściciel, 2026-09-26). */}
                      <MeasureShare mode={measureMode} source="configurator" />
                    </div>
                  </div>,
                  document.body,
                )
              : null}
            {measureSave ? (
              <PromoSaveModal
                variant="measure"
                quoteCode={measureSave.quoteCode}
                shareUrl={measureSave.shareUrl}
                remainingMs={measureSave.remainingMs}
                onClose={() => setMeasureSave(null)}
              />
            ) : null}
            <div className="hero-product-dimensions-grid" data-numeric-entry="">
              <label>
                Szerokość ({dimensionUnit})
                <input
                  type="text" data-dim-input="" data-numeric-field="" enterKeyHint="next" onKeyDown={numericEntryKey} autoComplete="off"
                  inputMode={dimensionUnit === "cm" ? "decimal" : "numeric"}
                  step={dimensionUnit === "cm" ? 0.1 : 1}
                  min={dimensionUnit === "cm" ? profile.widthMinMm / 10 : profile.widthMinMm}
                  max={dimensionUnit === "cm" ? (profile.widthMaxMm * 2) / 10 : profile.widthMaxMm * 2}
                  placeholder={`np. ${mmToInput(profile.widthDefaultMm, dimensionUnit)}`}
                  value={width}
                  onChange={(event) => setWidth(event.target.value)}
                  onBlur={handleDimensionBlur}
                />
              </label>
              <label>
                Wysokość ({dimensionUnit})
                <input
                  type="text" data-dim-input="" data-numeric-field="" enterKeyHint="next" onKeyDown={numericEntryKey} autoComplete="off"
                  inputMode={dimensionUnit === "cm" ? "decimal" : "numeric"}
                  step={dimensionUnit === "cm" ? 0.1 : 1}
                  min={dimensionUnit === "cm" ? profile.heightMinMm / 10 : profile.heightMinMm}
                  max={dimensionUnit === "cm" ? profile.heightMaxMm / 10 : profile.heightMaxMm}
                  placeholder={`np. ${mmToInput(profile.heightDefaultMm, dimensionUnit)}`}
                  value={height}
                  onChange={(event) => setHeight(event.target.value)}
                  onBlur={handleDimensionBlur}
                />
              </label>
              <label>
                Ilość
                <input
                  type="number" data-numeric-field="" enterKeyHint="done" onKeyDown={numericEntryKey}
                  inputMode="numeric"
                  min={1}
                  max={CART_QTY_MAX}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                />
              </label>
              <NumericDone />
            </div>
            {remeasureHint && !dimensionsValid ? (
              <p className="plisy-remeasure-hint" role="status">
                {remeasureHint}{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMeasureGuideOpen(true);
                    trackShopStep("configurator_measure_guide", "open", { mount: measureMode, source: "remeasure_hint" });
                  }}
                >
                  Jak mierzyć?
                </button>
              </p>
            ) : null}
            {splitActive ? (
              <div className="plisy-split-notice" role="status">
                <strong>
                  Okno {widthNum / 10} cm — zrobimy je z 2 plis po {pieceWidthMm / 10} cm.
                </strong>
                <span>
                  Jedna plisa ma najwyżej {profile.widthMaxMm / 10} cm, więc szersze okno dzielimy na dwie równe części. Cena jest za
                  obie plisy{quantityNum > 1 ? ` (razem ${quantityNum * 2} szt.)` : ""}.
                </span>
              </div>
            ) : null}
            {unitAskModal}
            {(width || height) && !dimensionsValid ? (
              <div className="hero-product-dimensions-error">
                {timesTenFix ? (
                  <p className="plisy-dimensions-hint">
                    {timesTenFix.fromMm ? "Wpisujesz w milimetrach? " : ""}
                    Czy chodziło Ci o {timesTenFix.widthMm / 10} × {timesTenFix.heightMm / 10} cm?
                    <button type="button" onClick={applyTimesTenFix}>
                      {timesTenFix.fromMm ? "Tak, przelicz na cm" : "Tak, popraw"}
                    </button>
                  </p>
                ) : looksLikeCm ? (
                  <p className="plisy-dimensions-hint">
                    {widthNum} × {heightNum} mm to tylko {widthNum / 10} × {heightNum / 10} cm — mniej niż najmniejsza plisa.
                    Wygląda na centymetry.
                    <button type="button" onClick={() => switchDimensionUnit("cm")}>
                      Tak, to centymetry
                    </button>
                  </p>
                ) : (
                  <p>
                    Szerokość {formatRange(profile.widthMinMm, profile.widthMaxMm)} (okno do{" "}
                    {dimensionUnit === "cm" ? `${(profile.widthMaxMm * 2) / 10} cm` : `${profile.widthMaxMm * 2} mm`} podzielimy na 2 plisy),
                    wysokość {formatRange(profile.heightMinMm, profile.heightMaxMm)}.
                    {dimensionUnit === "mm" ? " Masz wymiar w centymetrach? Przełącz jednostkę powyżej." : ""}
                  </p>
                )}
              </div>
            ) : null}
            {/* Po wpisaniu wymiarów baner nie ma już po co
                straszyć - klient je ma (właściciel, 2026-09-24). */}
            {!hasSizes ? (
              <button type="button" className="plisy-measure-later" onClick={openMeasureLater} disabled={measureSaveBusy}>
                <strong>Nie masz jeszcze wymiarów?</strong>
                <span>Wyślij sobie link i dokończ później →</span>
              </button>
            ) : null}
            {sagWarning ? <PlisySagNotice limitMm={sagLimitMm} /> : null}
            {oversizeSurcharge > 0 ? (
              <p className="plisy-oversize-note">
                Szerokość powyżej {PLISY_OVERSIZE_WIDTH_MM / 10} cm: dopłata za przesyłkę dłużycową{" "}
                <strong>+{formatZl(oversizeSurcharge)}</strong> (jednorazowo dla całego zamówienia, doliczana w koszyku).
              </p>
            ) : null}
            {similarHint && !width && !height ? (
              <p className="plisy-similar-hint" role="status">
                Kolejna plisa w tych samych kolorach i tkaninie - wpisz tylko jej wymiar.
              </p>
            ) : null}
            <label className="plisy-position-notes">
              Uwagi (opcjonalnie)
              <input type="text" value={positionNotes} maxLength={500} placeholder="np. salon lub łazienka" onChange={(event) => setPositionNotes(event.target.value)} />
            </label>
            <div className="plisy-position-form-footer">
              <span className="plisy-position-price">{totalPrice !== null && positions.length > 0 ? renderPrice(totalPrice) : ""}</span>
              <button
                type="button"
                className="plisy-position-add"
                onClick={handleAddPosition}
                disabled={!dimensionsValid}
              >
                {editingPositionId ? "Zapisz zmiany" : "+ Dodaj kolejną plisę"}
              </button>
            </div>
          </div>
        </div>
      </section>

      {positions.length > 0 ? (
        <div className="plisy-positions-list">
          <h4>Twój zestaw</h4>
          {positions.map((position, index) => {
            const rowPrice = positionPrice(position, selectedFabricGroupId, selectedFabric);
            return (
              <div key={position.id} className={`plisy-positions-row ${position.id === editingPositionId ? "is-editing" : ""}`}>
                <span className="plisy-positions-row-label">
                  {index + 1}. {position.widthMm ? positionSizeLabel(position) : "Uzupełnij wymiary"}, {position.qty} szt.
                  {position.wiz ? <small>{position.wiz.room ? ` · ${position.wiz.room}` : ""} · {positionOptions(position).fabric?.label} · {positionOptions(position).hardware?.label}</small> : null}
                </span>
                <span className="plisy-positions-row-price">{rowPrice ? renderPrice(rowPrice.total) : "—"}</span>
                <button
                  type="button"
                  className="plisy-positions-row-edit"
                  onClick={() => handleEditPosition(position)}
                  aria-label={`Edytuj pozycję ${index + 1}`}
                >
                  {position.widthMm ? "Edytuj" : "Wpisz wymiary"}
                </button>
                <button
                  type="button"
                  className="plisy-positions-row-remove"
                  onClick={() => handleRemovePosition(position.id)}
                  aria-label={`Usuń pozycję ${index + 1}`}
                >
                  ×
                </button>
              </div>
            );
          })}
          {setGrandTotal !== null ? (
            <div className="plisy-positions-total">
              <span>Razem za cały zestaw</span>
              <strong>{renderPrice(setGrandTotal)}</strong>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Cena zaraz po wymiarach (właściciel, 2026-10-01): standardowa i
          w promocji, z tym, co jest w cenie. Przed wyborem kolekcji - "od"
          (najtańsza kolekcja dla TYCH wymiarów), potem dokładna. */}
      {hasSizes ? (
        <div className="plisy-price-card" aria-live="polite">
          {(() => {
            // właściciel 3.11: „konieczne jest wybranie przez klienta materiału ZANIM zobaczy cenę … cena na końcu”
            // (przywiązanie, a bez rozczarowania, gdy po najtańszej „od” wybierze droższe zaciemnienie) - bez „od”
            if (!fabricGroupChosen) {
              return (
                <>
                  <span className="plisy-price-card-label">Cenę pokażemy, gdy wybierzesz rodzaj tkaniny – zaciemniającą, dekoracyjną albo termiczną.</span>
                  <span className="plisy-price-card-perks">W cenie: 5 lat gwarancji i 30 dni na zwrot</span>
                </>
              );
            }
            const exact = fabricGroupChosen && setGrandTotal !== null;
            const amount = exact ? setGrandTotal : cheapestSetPrice ? cheapestSetPrice.total : null;
            if (amount === null) {
              return <span className="plisy-price-card-label">Cenę policzymy po wyborze kolekcji tkaniny.</span>;
            }
            const promoAmount = promo ? applyPromoToPrice(amount, promo) : null;
            const hasPromo = promoAmount !== null && promoAmount < amount;
            return (
              <>
                <span className="plisy-price-card-label">
                  {exact ? `Cena ${priceScopeLabel}` : `Cena ${priceScopeLabel} — od`}
                </span>
                {hasPromo ? (
                  <span className="plisy-price-card-rows">
                    <span className="plisy-price-card-row is-regular">
                      <em>Standardowo</em>
                      <s>{formatZl(amount)}</s>
                    </span>
                    <span className="plisy-price-card-row is-promo">
                      <em>W promocji ({promoName(promo)})</em>
                      <strong>{formatZl(promoAmount)}</strong>
                    </span>
                  </span>
                ) : (
                  <span className="plisy-price-card-rows">
                    <span className="plisy-price-card-row is-promo">
                      <strong>{formatZl(amount)}</strong>
                    </span>
                  </span>
                )}
                {!exact && cheapestSetPrice ? (
                  <span className="plisy-price-card-note">
                    Kolekcja {cheapestSetPrice.groupLabel}. Dokładną cenę zobaczysz po wyborze koloru i tkaniny.
                  </span>
                ) : null}
                <span className="plisy-price-card-perks">W cenie: 5 lat gwarancji i 30 dni na zwrot</span>

                <QtyPromoTiers
                  productSlug="plisy"
                  total={amount}
                  units={effectivePositions.reduce((sum, position) => sum + position.qty, 0)}
                  from={!exact}
                />
              </>
            );
          })()}
        </div>
      ) : null}

              </>) : null}
              {/* Podgląd, informacja o ugięciu, kwota i "Dodaj do koszyka" */}
              {fabricChosen ? (
                <div ref={stepFourRef} className="hero-product-mini-summary is-revealed">
                  <h3>Plisa</h3>
                  <div className="hero-product-mini-summary-body">
                    <div className="plisa-preview-stage">
                      <PlisaPreview
                        fabricColor={selectedFabric?.color || ""}
                        hardwareColor={selectedHardware?.color || ""}
                        fabricLabel={selectedFabric?.label}
                        hardwareLabel={selectedHardware?.label}
                        honeycomb={/duo|plaster/i.test(`${selectedFabricGroup?.id || ""} ${selectedFabricGroup?.label || ""}`)}
                        widthMm={pieceWidthMm || undefined}
                      />
                    </div>
                    <dl>
                      {selectedMount ? (
                        <div>
                          <dt>Sposób montażu</dt>
                          <dd>{plisyMountNazwa(selectedMount)}</dd>
                        </div>
                      ) : null}
                      {selectedBracket ? (
                        <div>
                          <dt>Kolor uchwytów</dt>
                          <dd>{selectedBracket.label}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>Kolor listew</dt>
                        <dd>{selectedHardware?.label || "--"}</dd>
                      </div>
                      <div>
                        <dt>Rodzaj tkaniny</dt>
                        <dd>{selectedFabricGroup?.label || "--"}</dd>
                      </div>
                      <div>
                        <dt>Kolor tkaniny</dt>
                        <dd>{selectedFabric?.label || "--"}</dd>
                      </div>
                    </dl>
                  </div>
                  {!hasSizes ? (
                    <div className="plisy-missing-dims">
                      <span>Wpisz szerokość i wysokość, aby zobaczyć cenę.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setStepDimsCollapsed(false);
                          trackShopStep("configurator_jump_to_dims", "plisy", {});
                          window.setTimeout(() => {
                            positionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                          }, 80);
                        }}
                      >
                        Wpisz wymiary
                      </button>
                    </div>
                  ) : null}
                  {sagWarning ? <PlisySagNotice limitMm={sagLimitMm} /> : null}

                  {/* Kwota do zapłaty jako blok, nie szary wiersz: przekreślona
                      cena sprzed rabatu i zielona plakietka oszczędności
                      (właściciel, 2026-09-24). Ta sama oprawa co w koszyku. */}
                  {setGrandTotal !== null ? (
                    <div className="total-block">
                      <span className="total-block-left">
                        <span className="total-block-label">Razem</span>
                        {promoSavings > 0 ? (
                          <span className="total-block-savings">Oszczędzasz {formatZl(promoSavings)}</span>
                        ) : null}
                      </span>
                      <span className="total-block-right">
                        {promoSavings > 0 ? <s>{formatZl(setGrandTotal)}</s> : null}
                        <strong>{formatZl(payableGrandTotal ?? setGrandTotal)}</strong>
                      </span>
                    </div>
                  ) : null}

                  {/* Ile to wyjdzie w ratach - liczone od kwoty, którą
                      klient faktycznie zapłaci (właściciel, 2026-09-24). */}
                  <InstallmentOffer amount={payableGrandTotal} variant="compact" />

                  {/* Linia o CAŁY DOM nad przyciskiem (AGN-439): produkty mogą
                      być różne, liczy się ich liczba w koszyku. */}
                  {showPlisyPromoLine && onAddVariant ? (
                    <p className="plisy-final-promo-note">{plisyPromoLine}. Produkty mogą być różne.</p>
                  ) : null}

                  <button
                    ref={finalSubmitRef}
                    type="button"
                    className="hero-product-add-to-cart"
                    onClick={handleFinalSubmit}
                    disabled={!canFinalSubmit}
                  >
                    {submitLabel}
                  </button>
                  {/* AGN-937: pomiar to najczęstszy temat czatu, a część osób widzi
                      cenę i nie dodaje do koszyka - ten sam przewodnik co
                      „Jak mierzyć?” w kroku wymiarów, bez blokowania zakupu.
                      Warunek jak przy „Dodaj podobną” (onAddVariant), bo
                      isCartEdit włącza też montaż z szybkiej wyceny. */}
                  {onAddVariant && hasSizes ? (
                    <button
                      type="button"
                      className="plisy-final-measure-link"
                      onClick={() => {
                        setMeasureGuideOpen(true);
                        trackShopStep("configurator_measure_guide", "open", { mount: measureMode, source: "final_summary" });
                      }}
                    >
                      Nie masz pewności co do wymiaru? Zobacz, jak zmierzyć okno
                    </button>
                  ) : null}
                  {/* Tylko na stronie produktu (jest onAddVariant) - edycja pozycji
                      w koszyku zmienia jedną sztukę i nie ma zestawu. isCartEdit
                      się tu nie nadaje: montaż z szybkiej wyceny też go włącza. */}
                  {onAddVariant ? (
                    <button
                      type="button"
                      className="plisy-add-similar"
                      onClick={handleAddSimilar}
                      disabled={!canFinalSubmit}
                      title="Te same kolory i tkanina, inny wymiar"
                    >
                      <span>{effectivePositions.length > 1 ? "+ Dodaj kolejną podobną" : "+ Dodaj drugą podobną"}</span>
                      <small>te same kolory, inny wymiar</small>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {!selectedHardwareId ? (
        <p className="hero-product-config-hint">Wybierz kolor listew, aby przejść dalej.</p>
      ) : null}

      {/* Pasek mobilny „Dodaj do koszyka” (AGN-439/444/448) - przez portal, bo
          panel ma własny kontekst pozycjonowania i uwięziłby position: fixed. */}
      {stickyCtaVisible && typeof document !== "undefined"
        ? createPortal(
            <div className="plisy-sticky-cta" role="region" aria-label="Dodaj do koszyka">
              <div className="plisy-sticky-cta-row">
                <span className="plisy-sticky-cta-price">
                  <strong>{formatZl(payableGrandTotal ?? setGrandTotal ?? 0)}</strong>
                  <small>{priceScopeLabel}</small>
                </span>
                <button
                  type="button"
                  className="hero-product-add-to-cart plisy-sticky-cta-btn"
                  onClick={() => {
                    trackShopStep("add_to_cart_sticky", "plisy", { positions: effectivePositions.length, units: plisyUnitsInSet });
                    handleFinalSubmit();
                  }}
                >
                  Dodaj do koszyka
                </button>
              </div>
              <small className="plisy-sticky-cta-note">
                5 lat gwarancji · 30 dni na zwrot{showPlisyPromoLine ? ` · ${plisyPromoLine}` : ""}
              </small>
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
            <img
              src={optimizeImageUrl(internalZoomPreview.urls[internalZoomPreview.index], 1200, 80)}
              alt={internalZoomPreview.title}
              className="config-option-preview-image"
              loading="eager"
            />
            <p>{internalZoomPreview.title}</p>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Zasady montażu bez wiercenia (właściciel 10.12.2026) - widoczne zawsze,
 * gdy klient wybierze montaż bezinwazyjny, i w alercie zmiany montażu.
 * Ta sama wiedza jest w czacie (CRM core/lib/chat_bot.php, sekcja PLISY). */
function PlisyNonInvasiveRules({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`plisy-noninvasive-rules ${compact ? "is-compact" : ""}`} role="note">
      <strong className="plisy-noninvasive-rules-title">Montaż bez wiercenia – ważne przed pomiarem</strong>
      <ul>
        <li>
          <b>Jedna plisa na całe skrzydło.</b> Jeśli drzwi balkonowe mają poprzeczkę, plisa ją omija i zasłania całe skrzydło.
          Dwóch osobnych plis bez wiercenia na jednym skrzydle nie da się zamontować.
        </li>
        <li>
          <b>Tylko skrzydła otwierane.</b> Do okien stałych (fix, witrynowych), które się nie otwierają, montaż bez wiercenia nie
          pasuje – wtedy wybierz montaż przykręcany.
        </li>
        <li>Montaż przykręcany: osobna plisa na każdą szybę (skrzydło z poprzeczką = 2 plisy).</li>
      </ul>
    </div>
  );
}
