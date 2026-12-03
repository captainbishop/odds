"use client";

import { ChevronLeft, ChevronRight, Pause, Play, Radio } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { MarketHeadlines } from "../lib/market-headlines";
import type { Market, Story } from "../lib/types";
import { clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";
import "./market-news.css";

export function MarketNews({ market, openStory }: { market: Market; openStory: (story: Story) => void }) {
  const heading = useId();
  const [activeUrl, setActiveUrl] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [motion, setMotion] = useState(false);
  const [visible, setVisible] = useState(true);
  const query = new URLSearchParams({ venue: market.venue, id: market.id });
  const request = useRemote<MarketHeadlines>(visible ? "/api/market-news?" + query : null, 45_000);
  const stories = request.value?.stories;
  const count = stories?.length ?? 0;
  const index = Math.max(0, stories?.findIndex(({ url }) => url === activeUrl) ?? 0);
  const current = stories?.[index];
  const currentUrl = current?.url;
  const rotating = count > 1 && motion && visible && !paused && !hovered && !focused;

  useEffect(() => {
    if (currentUrl) setActiveUrl(currentUrl);
  }, [currentUrl]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: no-preference)");
    function checkMotion() { setMotion(media.matches); }
    function checkVisibility() { setVisible(!document.hidden); }
    checkMotion();
    checkVisibility();
    media.addEventListener("change", checkMotion);
    document.addEventListener("visibilitychange", checkVisibility);
    return () => {
      media.removeEventListener("change", checkMotion);
      document.removeEventListener("visibilitychange", checkVisibility);
    };
  }, []);

  useEffect(() => {
    if (!rotating || !stories) return;
    const timer = window.setTimeout(() => setActiveUrl(stories[(index + 1) % stories.length].url), 8000);
    return () => window.clearTimeout(timer);
  }, [rotating, stories, index]);

  function select(step: number) {
    if (stories?.length) setActiveUrl(stories[(index + step + stories.length) % stories.length].url);
  }

  return <section className="market-news" aria-labelledby={heading}
    onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
    onPointerLeave={(event) => { if (event.pointerType === "mouse") setHovered(false); }}
    onFocus={() => setFocused(true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    <header className="market-news-heading">
      <h2 id={heading}><Radio size={15} aria-hidden="true"/>{request.value?.kind === "category" ? request.value.category + " headlines" : "Market news"}</h2>
      {count > 1 && <div className="market-news-controls" aria-label="Headline controls">
        <button className="icon-button" type="button" aria-label="Previous headline" onClick={() => select(-1)}><ChevronLeft size={16}/></button>
        <button className="icon-button" type="button" aria-label="Next headline" onClick={() => select(1)}><ChevronRight size={16}/></button>
        {motion && <button className="icon-button" type="button" aria-label={paused ? "Resume headlines" : "Pause headlines"} onClick={() => setPaused((value) => !value)}>
          {paused ? <Play size={14}/> : <Pause size={14}/>}
        </button>}
      </div>}
    </header>
    {current ? <div className="market-news-stage" aria-live={rotating ? "off" : "polite"} aria-atomic="true">
      <button className="market-news-story" type="button" key={current.url} onClick={() => openStory(current)} title={current.title}>
        <span className="market-news-source">{current.source} <span aria-hidden="true">·</span> <time dateTime={current.publishedAt} title={clock(current.publishedAt)}>
          {relativeTime(current.publishedAt, request.received ?? Date.parse(current.publishedAt))}
        </time></span>
        <span className="market-news-title">{current.title}</span>
      </button>
    </div> : <p className="market-news-empty fine">{request.loading ? "Checking publisher feeds…" : request.error ? "Headlines are temporarily unavailable." : "No recent related headlines."}</p>}
  </section>;
}
