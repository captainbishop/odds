"use client";

import { Radio } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { MarketHeadlines } from "../lib/market-headlines";
import type { Market, Story } from "../lib/types";
import { clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";
import "./market-news.css";

export function MarketNews({ market, openStory }: { market: Market; openStory?: (story: Story) => void }) {
  const [visible, setVisible] = useState(true);
  const query = new URLSearchParams({ venue: market.venue, id: market.id });
  const request = useRemote<MarketHeadlines>("/api/market-news?" + query, 15_000, 0, true);

  useEffect(() => {
    function checkVisibility() { setVisible(!document.hidden); }
    checkVisibility();
    document.addEventListener("visibilitychange", checkVisibility);
    return () => document.removeEventListener("visibilitychange", checkVisibility);
  }, []);

  return <HeadlineTicker stories={request.value?.stories ?? []} received={request.received} visible={visible} openStory={openStory}
    label={request.value?.kind === "category" ? request.value.category + " headlines" : "Market news"}
    empty={request.loading ? "Checking publisher feeds…" : request.error ? "Headlines are temporarily unavailable." : "No recent related headlines."}/>;
}

export function HeadlineTicker({ stories, received, visible, label, empty, openStory }: {
  stories: Story[]; received: number | null; visible: boolean; label: string; empty?: string; openStory?: (story: Story) => void;
}) {
  const heading = useId();
  const stage = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState<{ selected: string; outgoing: Story }>();
  const active = Math.max(0, stories.findIndex(({ url }) => url === slide?.selected));
  const current = stories[active];
  const rotates = stories.length > 1;
  const outgoing = rotates && slide && current?.url === slide.selected ? slide.outgoing : null;
  const advance = useEffectEvent(() => {
    if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        stage.current?.querySelector(":focus-visible")) return;
    setSlide({ selected: stories[(active + 1) % stories.length].url, outgoing: current });
  });
  useEffect(() => {
    if (!visible || !rotates) return;
    const timer = window.setInterval(advance, 6_000);
    return () => window.clearInterval(timer);
  }, [visible, rotates]);

  function headline(story: Story) {
    return <>
      <span className="market-news-source">{story.source} <span aria-hidden="true">·</span> <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>
        {relativeTime(story.publishedAt, received ?? Date.parse(story.publishedAt))}
      </time></span>
      <span className="market-news-title">{story.title}</span>
    </>;
  }

  function headlineItem(story: Story) {
    if (!openStory) return <Link className="market-news-story" key={story.url} title={story.title}
      href={"/?" + new URLSearchParams({ view: "home", story: story.url })} prefetch={false}>
      {headline(story)}
    </Link>;
    return <button className="market-news-story" type="button" key={story.url} onClick={() => openStory(story)} title={story.title}>{headline(story)}</button>;
  }

  return <section className="market-news" aria-labelledby={heading}>
    <header className="market-news-heading">
      <h2 id={heading}><Radio size={15} aria-hidden="true"/>{label}</h2>
    </header>
    {current ? <div className="market-news-stage" data-loop={rotates || undefined} ref={stage}>
      {outgoing && <div key={outgoing.url} className="market-news-outgoing" aria-hidden="true">
        <div className="market-news-story">{headline(outgoing)}</div>
      </div>}
      <div className="market-news-current" key={current.url} data-entering={Boolean(outgoing) || undefined}>{headlineItem(current)}</div>
      {rotates && <div className="market-news-list">{stories.map(headlineItem)}</div>}
    </div> : <div className="market-news-stage">{empty && <p className="market-news-empty fine">{empty}</p>}</div>}
  </section>;
}
