"use client";

import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { chartRanges, pointAtOrBefore } from "../lib/market-history";
import type { ChartPoint, ChartRange, MarketHistory } from "../lib/market-history";
import type { Market } from "../lib/types";
import { cents, clock } from "./display";
import { useRemote } from "./use-odds";
import "./outcome-chart.css";

export type ChartOutcome = { label: string; market: Market };
const ranges = Object.keys(chartRanges) as ChartRange[];
const width = 624;
const height = 224;
const top = 6;
const bottom = height - 8;
const maxSeries = 4;
const noOutcomes: ChartOutcome[] = [];

function runPoints(points: ChartPoint[], cadence: number) {
  const runs: ChartPoint[][] = [];
  for (const point of points) {
    const prior = runs.at(-1);
    if (!prior || point.time - prior.at(-1)!.time > cadence * 3) runs.push([point]);
    else prior.push(point);
  }
  return runs;
}

function priceTicks(prices: number[]) {
  if (!prices.length) return [1, .75, .5, .25, 0];
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const paddedSpan = Math.max(.04, (max - min) * 1.13);
  const rawStep = paddedSpan / 4;
  const scale = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 2.5, 5, 10].find((unit) => unit * scale >= rawStep) ?? 10) * scale;
  const low = Math.max(0, Math.floor((min - step * .15) / step) * step);
  const high = Math.min(1, Math.ceil((max + step * .15) / step) * step);
  const ticks = [high];
  for (let value = high - step; value > low + 1e-7; value -= step) ticks.push(value);
  return [...ticks, low];
}

function labelForAxis(time: number, range: ChartRange) {
  const options: Intl.DateTimeFormatOptions = chartRanges[range].seconds <= 86_400
    ? { hour: "2-digit", minute: "2-digit" }
    : { month: "short", day: "numeric" };
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(time * 1000);
}

export function OutcomeChart({ market, outcomes = noOutcomes }: { market: Market; outcomes?: ChartOutcome[] }) {
  const [range, setRange] = useState<ChartRange>("1D");
  const [chosen, setChosen] = useState<string[]>();
  const [cursor, setCursor] = useState<number | null>(null);
  const [keyboardInspect, setKeyboardInspect] = useState(false);
  const [revision, refresh] = useState(0);
  const binary = outcomes.length < 2;
  const options = useMemo(() => new Map(outcomes.map((outcome) => [outcome.market.id, outcome])), [outcomes]);
  const available = [market.id, ...outcomes.filter((option) => option.market.id !== market.id).map((option) => option.market.id)];
  const selected = chosen ? [...new Set([market.id, ...chosen.filter((id) => options.has(id))])].slice(0, maxSeries) : available.slice(0, maxSeries);
  const ids = binary ? [market.id] : [...selected].sort();
  const query = new URLSearchParams({ venue: market.venue, range, binary: binary ? "1" : "0" });
  ids.forEach((id) => query.append("id", id));
  const source = useRemote<MarketHistory>("/api/market-history?" + query, 60_000, revision);
  const history = source.value;
  const series = useMemo(() => history?.lines.map((line) => ({ ...line, runs: runPoints(line.points, history.cadence) })) ?? [], [history]);
  const observations = useMemo(() => [...new Set(series.flatMap(({ points }) => points.map(({ time }) => time)))].sort((a, b) => a - b), [series]);
  const ticks = useMemo(() => priceTicks(series.flatMap(({ points }) => points.map(({ price }) => price))), [series]);
  const high = ticks[0];
  const low = ticks.at(-1)!;
  const plotY = (price: number) => top + (high - price) / (high - low) * (bottom - top);
  const span = history ? Math.max(1, history.end - history.start) : 1;
  const plotX = (time: number) => (time - (history?.start ?? 0)) / span * width;

  function toggle(id: string) {
    if (id === market.id) return;
    setCursor(null);
    setChosen(selected.includes(id) ? selected.filter((value) => value !== id)
      : [market.id, ...selected.filter((value) => value !== market.id).slice(0, maxSeries - 2), id]);
  }

  function inspect(event: PointerEvent<SVGSVGElement>) {
    if (!history || !observations.length) return;
    setKeyboardInspect(false);
    const bounds = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const time = history.start + fraction * span;
    setCursor(observations.reduce((nearest, point) => Math.abs(point - time) < Math.abs(nearest - time) ? point : nearest));
  }

  function step(event: KeyboardEvent<SVGSVGElement>) {
    if (!observations.length || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    setKeyboardInspect(true);
    const current = cursor === null ? observations.length - 1 : Math.max(0, observations.findIndex((value) => value >= cursor));
    const index = event.key === "Home" ? 0 : event.key === "End" ? observations.length - 1
      : Math.max(0, Math.min(observations.length - 1, current + (event.key === "ArrowLeft" ? -1 : 1)));
    setCursor(observations[index]);
  }

  return <figure className="outcome-chart" aria-label="Outcome price chart">
    <div className="outcome-chart-heading">
      <div><h2>Price history</h2>{cursor !== null && <time dateTime={new Date(cursor * 1000).toISOString()}>{clock(cursor * 1000)}</time>}</div>
      {!binary && <details className="outcome-picker">
        <summary>Outcomes <ChevronDown size={15} aria-hidden="true"/></summary>
        <div className="outcome-picker-options">
          <p>Compare up to {maxSeries}. Uncheck an outcome to make room for another.</p>
          {outcomes.map(({ label, market: option }) => <label key={option.id}>
            <input type="checkbox" checked={selected.includes(option.id)}
              disabled={option.id === market.id || (!selected.includes(option.id) && selected.length >= maxSeries)}
              onChange={() => toggle(option.id)}/>
            <span>{label}</span>
          </label>)}
        </div>
      </details>}
    </div>
    {series.length > 0 && <ul className="outcome-legend" aria-label={cursor === null ? "Latest outcome prices" : "Most recent prices before the selected time"}
      aria-live={keyboardInspect ? "polite" : "off"}>
      {series.map((line, index) => {
        const fallbackPrice = options.get(line.id)?.market.price ?? (line.id === market.id && line.index === 0 ? market.price : null);
        const price = cursor !== null ? pointAtOrBefore(line.points, cursor, history!.cadence * 2)?.price ?? null
          : line.latest ?? fallbackPrice ?? line.points.at(-1)?.price ?? null;
        return <li key={line.id + ":" + line.index} data-series={index} data-implied={line.basis === "implied"}>
          <span className="outcome-legend-key" aria-hidden="true"/>
          <span>{binary ? line.label : options.get(line.id)?.label ?? line.label}</span>
          <strong>{cents(price)}</strong>
        </li>;
      })}
    </ul>}
    {history && observations.length > 0 ? <div className="outcome-plot">
      <svg viewBox={"0 0 " + width + " " + height} preserveAspectRatio="none" tabIndex={0} role="img"
        aria-label="Price history. Use the arrow keys or a pointer to inspect observed prices."
        onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setCursor(null)} onKeyDown={step} onBlur={() => setCursor(null)}>
        {ticks.map((tick) => <path key={tick} className="outcome-gridline" d={"M0 " + plotY(tick) + " H" + width}/>)}
        {series.map((line, index) => <g key={line.id + ":" + line.index} data-series={index} data-implied={line.basis === "implied"}>
          {line.runs.map((run) => run.length > 1
            ? <polyline key={run[0].time} points={run.map(({ time, price }) => plotX(time).toFixed(2) + "," + plotY(price).toFixed(2)).join(" ")}
              fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke"/>
            : <circle key={run[0].time} cx={plotX(run[0].time)} cy={plotY(run[0].price)} r="2.2" fill="currentColor"/>)}
        </g>)}
        {cursor !== null && <path className="outcome-crosshair" d={"M" + plotX(cursor) + " 0 V" + height}/>}
        {series.map((line, index) => {
          const point = cursor === null ? line.points.at(-1) : pointAtOrBefore(line.points, cursor, history.cadence * 2);
          return point && <circle key={line.id + ":" + line.index} data-series={index} cx={plotX(point.time)} cy={plotY(point.price)} r="3.5" fill="currentColor"/>;
        })}
      </svg>
      <div className="outcome-price-axis" aria-hidden="true">
        {ticks.map((tick) => <span key={tick} style={{ top: plotY(tick) / height * 100 + "%" }}>{cents(tick)}</span>)}
      </div>
      <div className="outcome-time-axis" aria-hidden="true">
        {[0, .25, .5, .75, 1].map((part) => <span key={part}>{labelForAxis(history.start + span * part, range)}</span>)}
      </div>
    </div> : <div className="outcome-chart-empty">
      <p role="status">{source.loading ? "Loading price history…" : source.error ? "Price history is unavailable."
        : "No price samples in this range."}</p>
      {source.error && <button type="button" className="text-button" onClick={() => refresh((value) => value + 1)}>Retry</button>}
    </div>}
    <figcaption>
      <span>{market.venue}{history && " · " + history.cadence / 60 + "m intervals"}</span>
      <div className="outcome-ranges" role="group" aria-label="Chart range">
        {ranges.map((item) => <button type="button" key={item} aria-pressed={range === item} onClick={() => { setCursor(null); setRange(item); }}>{item}</button>)}
      </div>
      {history && history.unavailable.length > 0 && <p className="fine">Some outcome histories are unavailable.</p>}
    </figcaption>
  </figure>;
}
