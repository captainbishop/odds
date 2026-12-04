"use client";

import { Radio } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import type { MarketHeadlines } from "../lib/market-headlines";
import type { Feed, Market, Story } from "../lib/types";
import { clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";
import "./market-news.css";

export function MarketNews({ market, openStory, includeRecent = false }: { market: Market; openStory?: (story: Story) => void; includeRecent?: boolean }) {
  const heading = useId();
  const [visible, setVisible] = useState(true);
  const query = new URLSearchParams({ venue: market.venue, id: market.id });
  const request = useRemote<MarketHeadlines>(visible ? "/api/market-news?" + query : null, 45_000);
  const relevant = request.value?.stories ?? [];
  const recent = useRemote<Feed>(visible && includeRecent && !request.loading && relevant.length < 3 ? "/api/feed?section=headlines" : null, 45_000);
  const seen = new Set(relevant.map(({ url }) => url));
  const additional = recent.value?.stories.filter(({ url }) => !seen.has(url)).slice(0, 5 - relevant.length) ?? [];
  const stories = [...relevant, ...additional];
  const label = additional.length ? "Latest headlines" : request.value?.kind === "category" ? request.value.category + " headlines" : "Market news";
  const count = stories.length;

  useEffect(() => {
    function checkVisibility() { setVisible(!document.hidden); }
    checkVisibility();
    document.addEventListener("visibilitychange", checkVisibility);
    return () => document.removeEventListener("visibilitychange", checkVisibility);
  }, []);

  function headline(story: Story) {
    return <>
      <span className="market-news-source">{story.source} <span aria-hidden="true">·</span> <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>
        {relativeTime(story.publishedAt, Math.max(request.received ?? 0, recent.received ?? 0) || Date.parse(story.publishedAt))}
      </time></span>
      <span className="market-news-title">{story.title}</span>
    </>;
  }

  function headlineItem(story: Story, duplicate = false) {
    if (!openStory) return <Link className="market-news-story" key={story.url} title={story.title}
      href={"/?" + new URLSearchParams({ view: "home", story: story.url })} prefetch={false} tabIndex={duplicate ? -1 : undefined}>
      {headline(story)}
    </Link>;
    return duplicate
      ? <div className="market-news-story" key={story.url} onClick={() => openStory(story)} title={story.title}>{headline(story)}</div>
      : <button className="market-news-story" type="button" key={story.url} onClick={() => openStory(story)} title={story.title}>{headline(story)}</button>;
  }

  return <section className="market-news" aria-labelledby={heading}>
    <header className="market-news-heading">
      <h2 id={heading}><Radio size={15} aria-hidden="true"/>{label}</h2>
    </header>
    {count > 0 ? <div className="market-news-stage" data-loop={count > 1 || undefined}>
      <div className="market-news-track" data-idle={!visible || undefined} style={{ animationDuration: `${count * 8}s` }}>
        <div className="market-news-list">{stories.map(story => headlineItem(story))}</div>
        {count > 1 && <div className="market-news-list market-news-repeat" aria-hidden="true">
          {stories.map(story => headlineItem(story, true))}
        </div>}
      </div>
    </div> : <p className="market-news-empty fine">{request.loading || (includeRecent && recent.loading) ? "Checking publisher feeds…" : request.error ? "Headlines are temporarily unavailable." : "No recent related headlines."}</p>}
  </section>;
}
