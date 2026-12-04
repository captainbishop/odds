"use client";

import { Radio } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { MarketHeadlines } from "../lib/market-headlines";
import type { Market, Story } from "../lib/types";
import { clock, relativeTime } from "./display";
import { useRemote } from "./use-odds";
import "./market-news.css";

export function MarketNews({ market, openStory }: { market: Market; openStory: (story: Story) => void }) {
  const heading = useId();
  const [visible, setVisible] = useState(true);
  const query = new URLSearchParams({ venue: market.venue, id: market.id });
  const request = useRemote<MarketHeadlines>(visible ? "/api/market-news?" + query : null, 45_000);
  const stories = request.value?.stories;
  const count = stories?.length ?? 0;

  useEffect(() => {
    function checkVisibility() { setVisible(!document.hidden); }
    checkVisibility();
    document.addEventListener("visibilitychange", checkVisibility);
    return () => document.removeEventListener("visibilitychange", checkVisibility);
  }, []);

  function headline(story: Story) {
    return <>
      <span className="market-news-source">{story.source} <span aria-hidden="true">·</span> <time dateTime={story.publishedAt} title={clock(story.publishedAt)}>
        {relativeTime(story.publishedAt, request.received ?? Date.parse(story.publishedAt))}
      </time></span>
      <span className="market-news-title">{story.title}</span>
    </>;
  }

  return <section className="market-news" aria-labelledby={heading}>
    <header className="market-news-heading">
      <h2 id={heading}><Radio size={15} aria-hidden="true"/>{request.value?.kind === "category" ? request.value.category + " headlines" : "Market news"}</h2>
    </header>
    {stories?.length ? <div className="market-news-stage" data-loop={count > 1 || undefined}>
      <div className="market-news-track" data-idle={!visible || undefined} style={{ animationDuration: `${count * 8}s` }}>
        <div className="market-news-list">
          {stories.map(story => <button className="market-news-story" type="button" key={story.url}
            onClick={() => openStory(story)} title={story.title}>{headline(story)}</button>)}
        </div>
        {count > 1 && <div className="market-news-list market-news-repeat" aria-hidden="true">
          {stories.map(story => <div className="market-news-story" key={story.url}
            onClick={() => openStory(story)} title={story.title}>{headline(story)}</div>)}
        </div>}
      </div>
    </div> : <p className="market-news-empty fine">{request.loading ? "Checking publisher feeds…" : request.error ? "Headlines are temporarily unavailable." : "No recent related headlines."}</p>}
  </section>;
}
