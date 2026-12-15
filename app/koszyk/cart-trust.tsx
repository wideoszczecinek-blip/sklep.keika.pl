"use client";

// Pasek zaufania przy podsumowaniu i płatności (od 2.11 dla wszystkich - test „premium” zakończony).
// Agencja 2.11: od wyłączenia SEZON20 z koszyka do kasy przechodzi 12 % zamiast 31 % - cenę trzeba uzasadnić
// jakością: 5 lat gwarancji · 30 dni na zwrot · dostawa 0 zł · produkcja na wymiar, raty i PayPo, krótko dlaczego warto.
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import type { LinkProduktu } from "@/lib/cart-product-links";
import { crmGetJson } from "@/lib/crm-get";
import InstallmentOffer from "@/app/components/installment-offer";
import { installmentsAvailable, monthlyInstallment, pickFriendlyInstallmentCount } from "@/lib/installments";
import { PremiumPerks, przerwaSwiatecznaAktywna } from "@/features/plisy/Premium";
import { przewidywanaDostawa, type DeliveryEta } from "@/lib/delivery-eta";
import { CRM_PUBLIC_BASE } from "@/app/components/payment-methods";

export function useRatyPaypo(): { raty: boolean; paypo: boolean } {
  const [v, setV] = useState({ raty: false, paypo: false });
  useEffect(() => {
    let alive = true;
    crmGetJson<Record<string, unknown>>(`${CRM_PUBLIC_BASE}/site`)
      .then((json) => {
        if (!alive) return;
        const c = (json?.checkout && typeof json.checkout === "object" ? json.checkout : {}) as Record<string, unknown>;
        const routing = (c.payment_routing && typeof c.payment_routing === "object" ? c.payment_routing : {}) as Record<string, { enabled?: boolean }>;
        const p24 = c.p24_enabled === true;
        setV({
          raty: p24 && c.p24_installments_enabled === true,
          paypo: routing.paypo ? routing.paypo.enabled === true : p24 && c.p24_paypo_enabled === true,
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return v;
}

/** Płynne rozsunięcie elementu, który pojawia się dopiero po dociągnięciu danych
 * (raty i PayPo z /site, reguły CAŁY DOM z konfiguracji sklepu, komunikaty przy
 * kodzie). Zamiast skoku treści: wysokość rozwija się od zera, reszta koszyka
 * zjeżdża płynnie (właściciel 9.11.2026). Po animacji zdejmujemy overflow, żeby
 * nie przycinać cieni i podpowiedzi. */
export function Reveal({ children, className = "" }: { children: ReactNode; className?: string }) {
  const [settled, setSettled] = useState(false);
  return (
    <div
      className={`cart-reveal${settled ? " is-settled" : ""}${className ? ` ${className}` : ""}`}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setSettled(true);
      }}
    >
      <div className="cart-reveal-inner">{children}</div>
    </div>
  );
}

export default function CartTrust({ shippingFree }: { shippingFree: boolean }) {
  return <div className="pm-cart-trust"><PremiumPerks shippingFree={shippingFree} /></div>;
}

export function CartFinance({ amount }: { amount: number }) {
  const options = useRatyPaypo();
  const raty = options.raty && installmentsAvailable(amount);
  const paypo = options.paypo;
  const [choice, setChoice] = useState<"raty" | "paypo">("raty");
  if (!raty && !paypo) return null;
  const active = raty && paypo ? choice : raty ? "raty" : "paypo";
  return (
    <Reveal>
    <section className="checkout-finance" aria-label="Elastyczne płatności">
      <div className="checkout-finance-card" key={active}>
        <img className="checkout-finance-logo" src={active === "raty" ? "/checkout/przelewy24.svg" : "/paypo/paypo-logo.svg"} alt={active === "raty" ? "Przelewy24" : "PayPo"} width={106} height={30} />
        <div className="checkout-finance-copy">
          <strong>{active === "raty" ? "Urządź wnętrze. Zapłać w ratach." : "Zamów dziś. Zapłać do 30 dni."}</strong>
          {active === "raty" ? <InstallmentOffer amount={amount} variant="compact" /> : <p>Wybierz PayPo przy płatności. Decyzję otrzymasz online.</p>}
        </div>
      </div>
      {raty && paypo ? <div className="checkout-finance-switch" aria-label="Karty płatności">
        <button type="button" aria-pressed={active === "raty"} onClick={() => setChoice("raty")}>Raty</button>
        <button type="button" aria-pressed={active === "paypo"} onClick={() => setChoice("paypo")}>PayPo</button>
      </div> : null}
    </section>
    </Reveal>
  );
}

/** Próg, od którego rata pojawia się na samej górze koszyka (właściciel 8.11.2026,
 * audyt: koszyki ≥ 1000 zł to 41 % utkniętych w koszyku i tylko 21 % kupujących). */
export const FINANCE_TOP_THRESHOLD = 1000;

function ratyWord(count: number): string {
  const last = count % 10;
  const lastTwo = count % 100;
  return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14) ? "raty" : "rat";
}

/** Krótka linia „od X zł/mies.” nad listą pozycji przy dużym koszyku - raty i PayPo
 * są dalej w karcie podsumowania, ale tam klient z dużą sumą często nie dochodzi. */
export function CartFinanceTop({ amount }: { amount: number }) {
  const options = useRatyPaypo();
  if (!Number.isFinite(amount) || amount < FINANCE_TOP_THRESHOLD) return null;
  const raty = options.raty && installmentsAvailable(amount);
  const paypo = options.paypo;
  if (!raty && !paypo) return null;
  const count = raty ? pickFriendlyInstallmentCount(amount, undefined, 40, 120) : 0;
  const monthly = raty ? monthlyInstallment(amount, count) : 0;
  return (
    <Reveal>
    <aside className="checkout-finance-top" aria-label="Płatność w ratach">
      <span className="checkout-finance-top-mark" aria-hidden="true">
        %
      </span>
      <span className="checkout-finance-top-copy">
        {raty ? (
          <>
            Rozłóż na raty: <strong>od {monthly.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł/mies.</strong>{" "}
            <small>({count} {ratyWord(count)}, Przelewy24)</small>
          </>
        ) : null}
        {raty && paypo ? " · " : null}
        {paypo ? (
          <>
            <strong>PayPo:</strong> zamów dziś, zapłać do 30 dni
          </>
        ) : null}
      </span>
    </aside>
    </Reveal>
  );
}

// Baner CAŁY DOM (właściciel 8.11): „Dodaj jeszcze 1 sztukę” prowadzi do produktu z koszyka; gdy w koszyku są różne
// produkty, po kliknięciu pytamy, który klient chce skonfigurować.
export function BundleBanner({ text, produkty = [] }: { text: string; produkty?: LinkProduktu[] }) {
  const [wybor, setWybor] = useState(false);
  const discount = /-(\d+(?:[,.]\d+)?)\s*%/.exec(text)?.[1];
  const dodaj = /^Dodaj jeszcze/i.test(text) && produkty.length > 0;
  const tresc = (
    <>
      <div className="checkout-bundle-art" aria-hidden="true">
        {discount ? <b>−{discount}%</b> : <svg viewBox="0 0 32 32" width="35" height="35" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 15 16 4l13 11M7 13v14h18V13M13 27v-8h6v8" /></svg>}
      </div>
      <div className="checkout-bundle-copy">
        <strong>CAŁY DOM</strong>
        <span>{text}</span>
        {dodaj ? (
          <em className="checkout-bundle-go">
            {produkty.length === 1 ? `Dodaj: ${produkty[0].label.toLowerCase()}` : "Wybierz produkt"} <i aria-hidden="true">→</i>
          </em>
        ) : null}
      </div>
    </>
  );
  if (!dodaj) {
    return (
      <Reveal>
        <aside className="checkout-bundle-banner" aria-label="Promocja Cały Dom">
          {tresc}
        </aside>
      </Reveal>
    );
  }
  if (produkty.length === 1) {
    return (
      <Reveal>
        <Link href={produkty[0].href} className="checkout-bundle-banner is-link">
          {tresc}
        </Link>
      </Reveal>
    );
  }
  return (
    <Reveal>
    <div className="checkout-bundle-wrap">
      <button type="button" className="checkout-bundle-banner is-link" aria-expanded={wybor} onClick={() => setWybor((v) => !v)}>
        {tresc}
      </button>
      {wybor ? (
        <div className="checkout-bundle-choice" role="group" aria-label="Który produkt chcesz skonfigurować?">
          <p>Który produkt chcesz skonfigurować?</p>
          {produkty.map((p) => (
            <Link key={p.slug} href={p.href}>
              {p.label} <i aria-hidden="true">→</i>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
    </Reveal>
  );
}

// ---------------------------------------------------------------- termin dostawy (właściciel 9.11.2026)
// „Brakuje informacji o czasie wysyłki – w naszym przypadku to nie jest najlepsza informacja, więc trzeba dać to
// dobrym, przemyślanym banerem: Twoje zamówienie wyprodukujemy w ciągu maksymalnie x dni. Będzie u Ciebie
// NAJPÓŹNIEJ w poniedziałek yy.yy – na ładnym banerze z graficznym tłem.” Termin = najdłuższa produkcja w koszyku
// (dni robocze, bez świąt), wysyłka po produkcji, kurier 24 h.

// Dni produkcji i liczenie daty: lib/delivery-eta.ts (to samo liczy strona zamówienia po zakupie).
// Od 10.11.2026 baner widzi połowa ruchu (test lib/cart-eta-ab.ts) - decyduje app/koszyk/page.tsx.
export function CartDostawaBaner({ slugs }: { slugs: string[] }) {
  const [daty, setDaty] = useState<DeliveryEta | null>(null);
  const klucz = slugs.join("|");
  useEffect(() => {
    setDaty(przewidywanaDostawa(slugs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [klucz]);
  if (!daty) return null;
  const data = daty.data;
  if (przerwaSwiatecznaAktywna()) {
    // przerwa świąteczna 2026/27 (właściciel 15.12) - zamiast „wyprodukujemy w x dni” uzasadnienie i data po Nowym Roku
    return (
      <Reveal>
        <section className="cart-dostawa-baner" aria-label="Termin dostawy">
          <div className="cart-dostawa-copy">
            <p className="cart-dostawa-1">
              <b>Zamówienia świąteczne.</b> Między świętami a Nowym Rokiem robimy coroczną inwentaryzację, a święta – jak wszyscy – spędzamy z rodzinami.
            </p>
            <p className="cart-dostawa-2">
              Dostarczymy po Nowym Roku, <strong>najpóźniej {daty.dzien}</strong> <span className="cart-dostawa-data">{data}</span>
            </p>
            <p className="cart-dostawa-3">Zamawiając teraz, zajmujesz miejsce w kolejce produkcji · po produkcji kurier w 24 h</p>
          </div>
        </section>
      </Reveal>
    );
  }
  return (
    <Reveal>
      <section className="cart-dostawa-baner" aria-label="Termin dostawy">
        <div className="cart-dostawa-copy">
          <p className="cart-dostawa-1">
            Twoje zamówienie wyprodukujemy w ciągu <b>maksymalnie {daty.dni} dni roboczych</b>.
          </p>
          <p className="cart-dostawa-2">
            Będzie u Ciebie <strong>najpóźniej {daty.dzien}</strong> <span className="cart-dostawa-data">{data}</span>
          </p>
          <p className="cart-dostawa-3">Produkujemy na wymiar u nas w Polsce · po produkcji kurier w 24 h</p>
        </div>
      </section>
    </Reveal>
  );
}
