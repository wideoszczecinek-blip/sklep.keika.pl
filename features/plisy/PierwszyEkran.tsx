"use client";

// Strona plis, wersja 3.11 (właściciel: „przeanalizuj propozycję GPT – obecnie jest słabo”, „ma być jeden, bez testów
// i porządny”; plan Agencji 3.11). Cel: więcej osób wpisuje wymiary (ruch z Meta: ok. 2 min na stronie, wymiary
// wpisuje 3,7 %). Pierwszy ekran: korzyść, jedno zdanie, cena „od” z cennika, 4 znaczki, od razu pola wymiarów
// (QuickPrice v2) i ocena. Niżej krótko: Dlaczego KEIKA, bezpieczny zakup w jasnej formie, końcowy przycisk.
// Fakty tylko z landing-content.ts, company-legal.ts i CRM (opinie, zamówienia 2026, ustawienia płatności).
import { useEffect, useState } from "react";
import { trackShopStep } from "@/lib/track-step";
import { crmGetJson } from "@/lib/crm-get";
import { COMPANY_LEGAL, paymentOperatorsLabel, type PaymentFlags } from "@/lib/company-legal";
import { CRM_PUBLIC_BASE } from "@/app/components/payment-methods";
import { useCompanyRating } from "./Reviews";
import { opinieLabel } from "./LandingV2";
import { PRZERWA_DOPISEK, przerwaSwiatecznaAktywna, wysylkaZamowienia } from "./Premium";
import { OstatnieOpinie, type OstatniaOpinia } from "./OstatnieOpinie";
import LiveConfiguring from "@/app/components/live-configuring";

/** Liczba zamówień we wszystkich kanałach w 2026 r. (CRM: 7727 przy 2.11) - zaokrąglona w dół, jak w LejekDowod. */
const ZAMOWIEN_2026 = "ponad 7 000";

/** Korzyść, jedno zdanie, cena „od” (z serwera, bez migania) i 4 znaczki - nad polami wymiarów. */
// właściciel 3.11: „cena na końcu” - bez „od … zł” na pierwszym ekranie; pierwsza cena, jaką klient widzi,
// to cena jego okna po wyborze materiału (wycena v2, QuickPrice).
// właściciel 21.11: pod opisem „mały dowód społeczny” - ostatnie opinie kupujących ze sklepu (karuzela).
//
// 22.11 (właściciel: „skonfrontuj wątek GPT ze swoją wiedzą i stwórz definitywny landing”): nagłówek mówi, CO to jest
// (H1 „Plisy okienne na wymiar” w home-client), jedno zdanie o tym, jak działa, jedno o wyborze - zamiast hasła
// reklamowego i trzech akapitów. Pod spodem jedna linia oceny, jeden przycisk do wyceny i trzy fakty bezpiecznego
// zakupu. Cena dalej dopiero po wyborze materiału (właściciel 3.11; cena „od” na górze 4–7.11 dała mniej koszyków).
// Karuzela ostatnich opinii przeszła pod wycenę - wita klienta, który właśnie zobaczył cenę.
export function PlisyPierwszyEkran({
  onCena,
  onJakDziala,
  onOpinie,
}: {
  onCena: () => void;
  onJakDziala: () => void;
  onOpinie: () => void;
}) {
  return (
    <div className="pe-gora pe-gora--v3">
      {/* Teksty uzgodnione z GPT 22.11 wg uwag właściciela: korzyści klienta delikatnie, mniej o nas; jakość poparta
          gwarancją, pomoc telefoniczna, dobra cena dzięki nowoczesnej produkcji bez oszczędzania na jakości. */}
      <p className="pe-lead">
        Zasłoń dół okna przed spojrzeniami sąsiadów, górę przed słońcem albo całą szybę na noc.
      </p>
      <p className="pe-wybor">
        Plisę przesuwasz góra–dół, a okno otwierasz jak zwykle. Ponad 80 tkanin do wyboru. Nowoczesna produkcja daje
        dobrą cenę bez oszczędzania na jakości.
      </p>
      {/* właściciel 22.11: „zaraz pod opisem banerek, że X osób konfiguruje w tej chwili” - ten sam prawdziwy licznik
          co nad konfiguratorem (CRM online_count, od 2 osób, odświeżany co minutę) */}
      <LiveConfiguring />
      <LejekOcena onOpinie={onOpinie} />
      <div className="pe-cta">
        <button
          type="button"
          className="pm-btn pe-cta-btn"
          onClick={() => {
            trackShopStep("hero_cta", "plisy", { cel: "wycena" });
            onCena();
          }}
        >
          Sprawdź cenę swojej plisy
        </button>
        <p className="pe-cta-pod">
          <span>Dostawa 0 zł</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="pe-cta-link"
            onClick={() => {
              trackShopStep("hero_cta", "plisy", { cel: "jak_dziala" });
              onJakDziala();
            }}
          >
            Zobacz, jak działa ↓
          </button>
        </p>
      </div>
      <ul className="pe-fakty" aria-label="Bezpieczny zakup">
        <li>Jakość poparta 5-letnią gwarancją</li>
        <li>
          <a
            href={COMPANY_LEGAL.phoneHref}
            className="pe-fakty-tel"
            onClick={() => trackShopStep("call_click", "plisy", { source: "hero_fakt" })}
          >
            Pomoc telefoniczna 8–21, codziennie
          </a>
        </li>
        <li>30 dni na zwrot, także na wymiar</li>
      </ul>
    </div>
  );
}

/** Ostatnie opinie pod wyceną (22.11) - ten sam komponent co wcześniej na pierwszym ekranie. */
export function LejekOstatnieOpinie({ opinie }: { opinie?: OstatniaOpinia[] | null }) {
  return <OstatnieOpinie opinie={opinie} />;
}

/** Jedna linia oceny pod polami wymiarów. */
export function LejekOcena({ onOpinie }: { onOpinie: () => void }) {
  const rating = useCompanyRating();
  if (!rating) return <p className="pe-ocena pe-ocena--pusta" aria-hidden="true" />;
  const ocena = (Math.round(rating.average * 10) / 10).toLocaleString("pl-PL", { minimumFractionDigits: 1 });
  return (
    <button type="button" className="pe-ocena" onClick={onOpinie}>
      <span className="pm-stars" aria-hidden="true">★★★★★</span> <b>{ocena}</b> · {opinieLabel(rating.total)} · {ZAMOWIEN_2026} zamówień w 2026 r.
    </button>
  );
}

// Treść właściciela (3.11): „Plisa dopasowana do Ciebie” - pięć punktów jego słowami.
const DLACZEGO: [string, string][] = [
  ["Zasłaniasz dowolną część okna", "górę, dół albo środek szyby – okno otwierasz jak dawniej"],
  ["Wybierasz rodzaj materiału", "zaciemniający, dekoracyjny albo termiczny"],
  // właściciel 3.11: „wsparcie techniczne jest 7 dni w tyg” (godziny biura w company-legal: pon.–sb.)
  ["Prosty montaż", "czytelna instrukcja i wsparcie techniczne przez telefon 8–21, 7 dni w tygodniu"],
  ["5 lat gwarancji", "jesteśmy pewni swojej jakości"],
  ["30 dni na zwrot", "pełna gwarancja satysfakcji"],
];

export function LejekDlaczego() {
  return (
    <section className="pm-section" aria-labelledby="pe-dlaczego-t">
      <p className="pm-eyebrow">Dlaczego KEIKA</p>
      <h2 id="pe-dlaczego-t" className="pm-title">Plisa dopasowana do Ciebie</h2>
      <ul className="pe-dlaczego">
        {DLACZEGO.map(([b, s]) => (
          <li key={b}>
            <b>{b}</b>
            <span>{s}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Operatorzy płatności z ustawień sklepu w CRM - ten sam opis co w stopce. */
function useOperatorzy(): string {
  const [flags, setFlags] = useState<PaymentFlags | null>(null);
  useEffect(() => {
    let alive = true;
    crmGetJson<Record<string, unknown>>(`${CRM_PUBLIC_BASE}/site`)
      .then((json) => {
        const c = (json?.checkout && typeof json.checkout === "object" ? json.checkout : null) as PaymentFlags | null;
        if (alive && c) setFlags(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return paymentOperatorsLabel(flags);
}

/** Bezpieczny zakup - jasno i krótko, szczegóły po rozwinięciu (zamiast ciemnego bloku 5 kart). */
export function LejekBezpiecznie({ onPomiar }: { onPomiar: () => void }) {
  const c = COMPANY_LEGAL;
  const operatorzy = useOperatorzy();
  const d = wysylkaZamowienia();
  const kiedy = ["w niedzielę", "w poniedziałek", "we wtorek", "w środę", "w czwartek", "w piątek", "w sobotę"][d.getDay()];
  const punkty: { id: string; tytul: string; tresc: React.ReactNode }[] = [
    {
      id: "zwrot",
      tytul: "30 dni na zwrot – także plis na wymiar",
      tresc: "Plis robionych na wymiar zwykle nie da się oddać. U nas tak: odsyłasz w 30 dni bez podania przyczyny, oddajemy pieniądze.",
    },
    { id: "gwarancja", tytul: "5 lat gwarancji", tresc: `Produkujemy sami, od ${c.producingSince} roku – dlatego ręczymy za każdą plisę przez 5 lat.` },
    {
      id: "pomiar",
      tytul: "Pomyłka w pomiarze? Zmienimy wymiar bez kosztów",
      tresc: (
        <>
          Napisz zaraz po zamówieniu – zanim plisa trafi do produkcji, zmienimy wymiar bez kosztów.{" "}
          <button type="button" className="pm-link" onClick={onPomiar}>Jak zmierzyć w 2 minuty →</button>
        </>
      ),
    },
    {
      id: "firma",
      tytul: "Prawdziwa firma, bezpieczne płatności",
      tresc: (
        <>
          {c.legalName}, {c.street}, {c.postalCode} {c.city}, NIP {c.nip}. Płatności obsługują {operatorzy} – BLIK, karta, raty, PayPo, przelew albo przy odbiorze.{" "}
          <a href={c.phoneHref} className="pm-link" onClick={() => trackShopStep("call_click", "plisy", { source: "bezpieczny_zakup" })}>{c.phone} · {c.hours}</a>
        </>
      ),
    },
    {
      id: "wysylka",
      tytul: `Wyślemy najpóźniej ${kiedy}, ${d.toLocaleDateString("pl-PL", { day: "numeric", month: "long" })}`,
      tresc: `7 dni roboczych produkcji u nas w Polsce, potem kurier w 24 h. Dostawa 0 zł.${przerwaSwiatecznaAktywna() ? ` ${PRZERWA_DOPISEK}` : ""}`,
    },
  ];
  return (
    <section className="pm-section" aria-labelledby="pe-bezp-t">
      <p className="pm-eyebrow">Bezpieczny zakup</p>
      <h2 id="pe-bezp-t" className="pm-title">Kupujesz bez ryzyka</h2>
      <div className="pe-bezp">
        {punkty.map((p) => (
          <details key={p.id} onToggle={(e) => e.currentTarget.open && trackShopStep("bezpieczny_zakup_open", "plisy", { punkt: p.id })}>
            <summary>
              <span className="pe-bezp-ok" aria-hidden="true">✓</span>
              {p.tytul}
            </summary>
            <p>{p.tresc}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** Końcowy przycisk - wraca do pól wymiarów na górze. */
export function LejekKoniec({ onCena }: { onCena: () => void }) {
  return (
    <div className="pe-koniec">
      <p>Znasz już wymiar okna? Cenę zobaczysz od razu – bez rejestracji i bez zobowiązań.</p>
      <button
        type="button"
        className="pm-btn"
        onClick={() => {
          trackShopStep("lejek_koniec_cena", "plisy", {});
          onCena();
        }}
      >
        Sprawdź cenę swojej plisy
      </button>
    </div>
  );
}
