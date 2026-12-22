"use client";

import { useEffect, useState } from "react";

/**
 * Odbiór osobisty potwierdzany kodem SMS, jak zamówienie za pobraniem
 * (właściciel 22.12.2026). Treść SMS-a (szablon „pickup_verification” w CRM)
 * mówi o obowiązku odebrania zamówienia. Bez potwierdzenia płatność zostaje
 * zablokowana, a CRM (shop_public_orders_create) odrzuca zamówienie bez
 * ważnego kodu.
 */
export type PickupSmsState = {
  status: "idle" | "sending" | "sent" | "verifying" | "verified" | "error";
  token: string;
  code: string;
  error: string;
  /** Cyfry numeru, na który poszedł kod - zmiana numeru wymaga nowego kodu. */
  phone: string;
  sentAt: number;
};

export const PICKUP_SMS_IDLE: PickupSmsState = { status: "idle", token: "", code: "", error: "", phone: "", sentAt: 0 };

/** Tyle samo, co bezpiecznik w CRM (cod_sms_start.php). */
const RESEND_WAIT_MS = 60 * 1000;

export function phoneDigits(raw: string): string {
  return String(raw || "").replace(/\D+/g, "").slice(-9);
}

export function isPickupSmsVerified(state: PickupSmsState, currentPhone: string): boolean {
  return state.status === "verified" && state.token !== "" && state.phone === phoneDigits(currentPhone);
}

type Props = {
  state: PickupSmsState;
  phone: string;
  phoneValid: boolean;
  disabled?: boolean;
  onSend: () => void;
  onCode: (code: string) => void;
  onVerify: () => void;
};

export function PickupSmsConfirm({ state, phone, phoneValid, disabled, onSend, onCode, onVerify }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!state.sentAt) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t - state.sentAt > RESEND_WAIT_MS) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [state.sentAt]);
  const resendIn = state.sentAt ? Math.max(0, Math.ceil((RESEND_WAIT_MS - (now - state.sentAt)) / 1000)) : 0;

  const verified = isPickupSmsVerified(state, phone);
  const codeSent = !verified && state.token !== "" && state.phone === phoneDigits(phone);

  if (verified) {
    return (
      <div className="cart-pickup-sms is-verified" data-checkout-field="pickupSms">
        <strong>✓ Odbiór osobisty potwierdzony kodem SMS</strong>
        <span>Numer {phone}</span>
      </div>
    );
  }

  return (
    <div className={`cart-pickup-sms cart-cod-pending ${codeSent && !state.code ? "is-pulsing" : ""}`} data-checkout-field="pickupSms">
      <div className="cart-cod-pending-head">
        <strong>Potwierdź odbiór osobisty kodem SMS</strong>
        <span>
          Wpisanie kodu oznacza zobowiązanie do odebrania zamówienia w siedzibie KEIKA. Zamówienie odbierasz po naszym
          powiadomieniu, że jest gotowe.
        </span>
      </div>
      {state.error ? <div className="cart-checkout-error">{state.error}</div> : null}
      {codeSent ? (
        <>
          <div className="cart-cod-pending-row">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              className="cart-cod-pending-input"
              placeholder="123456"
              aria-label="Kod z SMS-a"
              value={state.code}
              disabled={disabled}
              onChange={(event) => onCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            />
            <button
              type="button"
              className="cart-cod-pending-confirm"
              onClick={onVerify}
              disabled={disabled || state.code.length !== 6 || state.status === "verifying"}
            >
              {state.status === "verifying" ? "Sprawdzamy…" : "Potwierdź"}
            </button>
          </div>
          <button type="button" className="cart-cod-resend" onClick={onSend} disabled={disabled || resendIn > 0}>
            {resendIn > 0 ? `Wyślij nowy kod (${resendIn} s)` : "Wyślij nowy kod"}
          </button>
        </>
      ) : (
        <div className="cart-cod-pending-row">
          <button
            type="button"
            className="cart-cod-pending-confirm"
            onClick={onSend}
            disabled={disabled || !phoneValid || state.status === "sending"}
          >
            {state.status === "sending" ? "Wysyłamy…" : phoneValid ? `Wyślij kod na ${phone}` : "Najpierw podaj numer telefonu"}
          </button>
        </div>
      )}
    </div>
  );
}
