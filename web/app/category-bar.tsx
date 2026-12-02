"use client";

import { ChevronDown } from "lucide-react";
import { useRef } from "react";

export function CategoryBar({ categories, featured, wideOnly, selected, select, label, moreLabel, className }: {
  categories: string[]; featured: readonly string[]; wideOnly: readonly string[];
  selected: string; select: (item: string) => void; label: string; moreLabel: string; className: string;
}) {
  const more = useRef<HTMLDetailsElement>(null);
  const visible = featured.filter((item) => categories.includes(item));
  const hidden = categories.filter((item) => !visible.includes(item) || wideOnly.includes(item));
  function closeMore(restoreFocus = false) {
    if (!more.current?.open) return;
    more.current.open = false;
    if (restoreFocus) more.current.querySelector("summary")?.focus();
  }
  return <div className="category-bar">
    <div className={`${className} category-strip`} aria-label={label} role="group">
      {visible.map((item) => <button type="button" key={item} className={wideOnly.includes(item) ? "category-wide" : undefined}
        aria-pressed={selected === item} onClick={() => { select(item); closeMore(); }}>{item}</button>)}
      {hidden.length > 0 && <details ref={more} className="category-more" data-selected={!visible.includes(selected)}
        data-compact-selected={wideOnly.includes(selected)} data-compact-only={hidden.every((item) => visible.includes(item))}
        onKeyDown={(event) => { if (event.key === "Escape" && more.current?.open) { event.stopPropagation(); closeMore(true); } }}>
        <summary aria-label={moreLabel} title={!visible.includes(selected) ? `${moreLabel} · ${selected}` : moreLabel}>
          More <ChevronDown size={15} aria-hidden="true"/>
        </summary>
        <div className="category-more-panel" aria-label="More categories" role="group">
          {hidden.map((item) => <button type="button" key={item} className={visible.includes(item) ? "category-compact" : undefined}
            aria-pressed={selected === item} onClick={() => { select(item); closeMore(true); }}>{item}</button>)}
        </div>
      </details>}
    </div>
  </div>;
}
