"use client";
import { useMemo, useState } from "react";
import { money, type Currency } from "@/lib/format";
import { dealPick, dealValue, isChoiceSlot, menuLite, resolveDeal } from "@/lib/options";
import type { MenuItem } from "@/lib/types";
import { localize } from "@/lib/i18n";
import { useI18n } from "./I18n";

/**
 * Bottom sheet for a combo deal: shows what's inside and lets the customer (or staff) pick each choice,
 * e.g. Drink 1: Pepsi, Drink 2: Sprite. Used on the menu and on the New order screen.
 */
export default function DealSheet({
  item,
  menu,
  currency,
  onClose,
  onAdd,
  basePrice,
  disabled = false,
}: {
  item: MenuItem;
  /** the whole menu, to look up the dishes inside */
  menu: MenuItem[];
  currency: Currency;
  onClose: () => void;
  onAdd: (choiceIds: string[], labels: string[], unitPrice: number, qty: number) => void;
  /** price of the deal before upgrades (e.g. the foodpanda price on New order) */
  basePrice?: number;
  disabled?: boolean;
}) {
  const { t, lang } = useI18n();
  const lite = useMemo(() => menuLite(menu), [menu]);
  const slots = item.deal?.slots ?? [];
  // pre-pick the first available choice for every pick
  const [picks, setPicks] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const s of slots) {
      if (!isChoiceSlot(s)) continue;
      const first = s.choices!.find((c) => lite.get(c.item_id)?.available);
      for (let n = 0; n < Math.max(1, s.qty); n++) if (first) init[`${s.id}.${n}`] = first.item_id;
    }
    return init;
  });
  const [qty, setQty] = useState(1);
  const [touched, setTouched] = useState(false);
  const name = (id: string) => {
    const m = menu.find((x) => x.id === id);
    return m ? localize(m.name, m.name_i18n, lang) : "?";
  };

  const choiceIds = Object.entries(picks).map(([k, id]) => {
    const [slot, n] = k.split(".");
    return dealPick(slot, Number(n), id);
  });
  const result = resolveDeal(item, choiceIds, lite);
  const base = basePrice ?? item.price;
  const unit = base + (result.ok ? result.extra : 0);
  const save = dealValue(item, lite) - base;

  function add() {
    setTouched(true);
    if (!result.ok) return;
    onAdd(result.choiceIds, result.picked.map((p) => p.name), unit, qty);
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-paper sm:rounded-3xl" onClick={(e) => e.stopPropagation()}
        role="dialog" aria-label={localize(item.name, item.name_i18n, lang)} data-testid="deal-sheet">
        {item.image_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.image_url} alt="" className="max-h-[45dvh] w-full bg-ink object-contain" />
        )}
        <div className="space-y-4 p-5">
          <div>
            <h2 className="text-xl font-bold">{localize(item.name, item.name_i18n, lang)}</h2>
            <p className="mt-1 flex items-center gap-2 font-semibold">
              {money(base, currency)}
              {save > 0 && <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-800">{t("saveAmount", { amount: money(save, currency) })}</span>}
            </p>
          </div>

          <div>
            <h3 className="mb-1.5 text-sm font-semibold text-muted">{t("whatsInside")}</h3>
            <ul className="space-y-1 text-sm" data-testid="deal-inside">
              {slots.filter((s) => !isChoiceSlot(s)).map((s) => (
                <li key={s.id} className="flex items-center gap-2"><span className="font-bold text-brand">{Math.max(1, s.qty)}×</span>{name(s.item_id ?? "")}</li>
              ))}
              {slots.filter(isChoiceSlot).map((s) => (
                <li key={s.id} className="flex items-center gap-2"><span className="font-bold text-brand">{Math.max(1, s.qty)}×</span>{s.label}</li>
              ))}
            </ul>
          </div>

          {slots.filter(isChoiceSlot).flatMap((s) =>
            Array.from({ length: Math.max(1, s.qty) }, (_, n) => {
              const key = `${s.id}.${n}`;
              const label = `${s.label}${s.qty > 1 ? ` ${n + 1}` : ""}`;
              return (
                <fieldset key={key}>
                  <legend className="mb-2 font-semibold">{t("chooseN", { label })}</legend>
                  <div className="flex flex-wrap gap-2">
                    {s.choices!.map((c) => {
                      const ok = lite.get(c.item_id)?.available;
                      const on = picks[key] === c.item_id;
                      return (
                        <button key={c.item_id} type="button" disabled={!ok} aria-pressed={on} onClick={() => setPicks({ ...picks, [key]: c.item_id })}
                          className={`min-h-11 rounded-xl border px-3 text-sm font-medium ${on ? "border-brand bg-brand/10 text-brand-dark" : "border-line"} ${ok ? "" : "opacity-40 line-through"}`}>
                          {name(c.item_id)}{c.extra ? ` +${money(c.extra, currency)}` : ""}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            }),
          )}

          {(touched || !result.ok) && !result.ok && <p className="text-sm text-red-700" role="alert">{result.error}</p>}

          <div className="flex items-center gap-3">
            <div className="flex items-center overflow-hidden rounded-xl border border-line">
              <button type="button" className="px-3 py-2 text-lg" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="Decrease">−</button>
              <span className="w-6 text-center font-semibold">{qty}</span>
              <button type="button" className="px-3 py-2 text-lg" onClick={() => setQty(qty + 1)} aria-label="Increase">+</button>
            </div>
            <button type="button" className="btn flex-1 py-3" onClick={add} disabled={disabled || !result.ok}>
              {result.ok || !disabled ? t("addPrice", { price: money(unit * qty, currency) }) : t("dealSoldOut")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
