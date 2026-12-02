"use client";

import { ChartNoAxesCombined, Check, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { MarketRef } from "../lib/community";
import type { Market, Venue } from "../lib/types";
import { marketKey } from "../lib/types";
import { cents } from "./display";

export type MarketChoice = MarketRef & Partial<Pick<Market, "price" | "category">>;
const venues = ["All", "Kalshi", "Polymarket"] as const;

export function MarketPicker({ label, placeholder = "Choose a market", value, markets, onChange }: {
  label?: string;
  placeholder?: string;
  value?: MarketChoice;
  markets: MarketChoice[];
  onChange: (market?: MarketChoice) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [venue, setVenue] = useState<Venue | "All">("All");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = markets.filter((market) => {
    if (venue !== "All" && venue !== market.venue) return false;
    const text = [market.title, market.venue, market.id, market.category, market.outcome].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const active = matches.findIndex((market) => marketKey(market) === activeKey);
  const current = value && marketKey(value);
  const optionId = (index: number) => id + "-market-" + index;

  useEffect(() => {
    if (open) search.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (active >= 0) document.getElementById(id + "-market-" + active)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);

  function close() {
    setOpen(false);
    setQuery("");
    setVenue("All");
    setActiveKey(null);
    trigger.current?.focus({ preventScroll: true });
  }

  function pick(market: MarketChoice) {
    onChange(market);
    close();
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const market = matches[Math.max(active, 0)];
      if (market) pick(market);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!matches.length) return;
    const next = event.key === "ArrowDown" ? Math.min(matches.length - 1, active + 1)
      : active < 0 ? matches.length - 1 : Math.max(0, active - 1);
    setActiveKey(marketKey(matches[next]));
  }

  return <div className="market-picker" onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    {label && <span id={id + "-label"} className="market-picker-label">{label}</span>}
    <div className="market-pick-field">
      <button type="button" ref={trigger} className="market-pick-trigger" aria-label={value ? "Change market" : placeholder}
        aria-describedby={label ? id + "-label" : undefined} aria-expanded={open} aria-controls={open ? id + "-panel" : undefined}
        onClick={() => open ? close() : setOpen(true)}>
        <ChartNoAxesCombined size={17} aria-hidden="true"/>
        <span className="market-pick-current">
          {value ? <><strong>{value.title}</strong><small>{value.venue} · {value.outcome}</small></> : placeholder}
        </span>
        <ChevronDown size={16} className="market-pick-chevron" aria-hidden="true"/>
      </button>
      {value && <button type="button" className="icon-button market-pick-remove" aria-label="Remove market" onClick={() => { onChange(undefined); close(); }}>
        <X size={17} aria-hidden="true"/>
      </button>}
    </div>
    {open && <div id={id + "-panel"} className="market-pick-panel">
      <div className="search market-pick-search">
        <Search size={17} aria-hidden="true"/>
        <input ref={search} type="search" role="combobox" aria-label="Search markets" aria-autocomplete="list" aria-expanded="true"
          aria-controls={id + "-results"} aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          autoComplete="off" spellCheck={false} placeholder="Search markets" value={query}
          onChange={(event) => { setQuery(event.target.value); setActiveKey(null); }} onKeyDown={navigate} />
      </div>
      <div className="market-pick-filters" role="group" aria-label="Market venue">
        {venues.map((item) => <button type="button" key={item} aria-pressed={item === venue} onClick={() => { setVenue(item); setActiveKey(null); }}>{item}</button>)}
      </div>
      <div id={id + "-results"} className="market-pick-results" role="listbox" aria-label="Matching markets">
        {matches.map((item, index) => {
          const key = marketKey(item);
          return <div key={key} id={optionId(index)} className="market-pick-row" role="option" aria-selected={index === active}
            onMouseDown={(event) => event.preventDefault()} onClick={() => pick(item)}>
            <span><strong>{item.title}</strong><small>{[item.venue, item.category, item.outcome].filter(Boolean).join(" · ")}</small></span>
            {key === current ? <Check size={17} className="market-pick-check" aria-hidden="true"/>
              : typeof item.price === "number" && <span className="market-pick-price">{cents(item.price)}</span>}
          </div>;
        })}
      </div>
      {matches.length === 0 && <p className="market-pick-empty" role="status">{markets.length ? "No matching markets." : "No markets are available."}</p>}
    </div>}
  </div>;
}
