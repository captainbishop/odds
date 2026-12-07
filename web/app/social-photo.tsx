"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Play } from "lucide-react";
import { imageTypes, maxImageBytes, maxVideoBytes, videoTypes } from "../lib/social-media";
import type { StoryVideo } from "../lib/types";

const maxEncodedBytes = Math.ceil(maxImageBytes / 3) * 4;

async function preparePhoto(file: File, avatar: boolean): Promise<string> {
  if (!imageTypes.some((type) => type === file.type)) throw new Error("Choose a JPG, PNG or WebP photo.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a photo smaller than 20 MB.");

  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("This photo couldn’t be read.");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser couldn’t prepare the photo.");
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    const scale = Math.min(1, 1440 / Math.max(image.naturalWidth, image.naturalHeight));
    const sourceWidth = avatar ? size : image.naturalWidth;
    const sourceHeight = avatar ? size : image.naturalHeight;
    const x = (image.naturalWidth - sourceWidth) / 2;
    const y = (image.naturalHeight - sourceHeight) / 2;
    for (const factor of [1, 0.5]) {
      canvas.width = avatar ? 256 : Math.max(1, Math.round(sourceWidth * scale * factor));
      canvas.height = avatar ? 256 : Math.max(1, Math.round(sourceHeight * scale * factor));
      context.drawImage(image, x, y, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
      const format = factor === 1 ? "image/webp" : "image/jpeg";
      const result = canvas.toDataURL(format, factor === 1 ? 0.8 : 0.75);
      if (result.startsWith(`data:${format};`) && result.length - result.indexOf(",") - 1 <= maxEncodedBytes) return result;
    }
    throw new Error("This photo is too large. Try a smaller one.");
  } finally { URL.revokeObjectURL(source); }
}

function videoType(file: File) {
  if (videoTypes.some((type) => type === file.type)) return file.type;
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  return extension === "mp4" ? "video/mp4" : extension === "mov" ? "video/quicktime" : extension === "webm" ? "video/webm" : undefined;
}

function readVideo(file: File, type: string) {
  if (!file.size || file.size > maxVideoBytes) throw new Error("Choose a video up to 3 MB.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(new Error("This video couldn’t be read.")));
    reader.readAsDataURL(file.slice(0, file.size, type));
  });
}

export function MediaPicker({ label, className, avatar = false, disabled, children, onPhoto, onVideo, onBusy, onError }: {
  label: string; className: string; avatar?: boolean; disabled?: boolean; children: ReactNode;
  onPhoto: (photo: string) => void | Promise<void>; onVideo?: (video: string) => void;
  onBusy?: (busy: boolean) => void; onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  return <>
    <input ref={input} type="file" accept={(onVideo ? [...imageTypes, ...videoTypes, ".mp4", ".mov", ".webm"] : imageTypes).join(",")}
      aria-label={label} tabIndex={-1} hidden
      onChange={async (event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file || lock.current || disabled) return;
        lock.current = true;
        setBusy(true); onBusy?.(true); onError("");
        try {
          const type = onVideo && videoType(file);
          if (onVideo && type) onVideo(await readVideo(file, type));
          else await onPhoto(await preparePhoto(file, avatar));
        }
        catch (cause) { onError(cause instanceof Error && cause.name !== "EncodingError" ? cause.message : "This photo couldn’t be read."); }
        finally { lock.current = false; setBusy(false); onBusy?.(false); }
      }}/>
    <button type="button" aria-label={label} title={label} className={className} disabled={disabled || busy}
      aria-busy={busy} onClick={() => input.current?.click()}>{children}</button>
  </>;
}

function publisherPhotoVariants(src: string) {
  const bbc = /^(https:\/\/ichef\.bbci\.co\.uk\/ace\/standard\/)\d+(\/[^\s,]+)$/.exec(src);
  return bbc && [480, 640, 960, 1024].map((width) => `${bbc[1]}${width}${bbc[2]} ${width}w`).join(", ");
}

export function Photo({ src, alt, className = "" }: { src: string; alt: string; className?: string }) {
  const [failure, setFailure] = useState<{ src: string; original: boolean }>();
  if (failure?.src === src && failure.original) return null;
  const variants = failure?.src === src ? undefined : publisherPhotoVariants(src) || undefined;
  return <img className={className} src={src} srcSet={variants} sizes={variants ? "(max-width: 660px) calc(100vw - 40px), 620px" : undefined}
    alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailure({ src, original: !variants })}/>;
}

function observeClip(node: HTMLElement, sync: (visible: boolean, allowAutoplay: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") return;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let inView = false;
  const update = () => sync(inView && !document.hidden, !motion.matches);
  const observer = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting && entry.intersectionRatio >= 0.55;
    update();
  }, { threshold: 0.55 });
  observer.observe(node);
  document.addEventListener("visibilitychange", update);
  motion.addEventListener("change", update);
  return () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", update);
    motion.removeEventListener("change", update);
  };
}

export function Video({ src, label, poster, preview, fallback }: {
  src: string; label: string; poster?: string; preview?: boolean; fallback?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = ref.current;
    if (preview || !player) return;
    let manuallyPaused = false;
    let visibilityPause = false;
    const onPause = () => {
      if (!visibilityPause && !player.ended) manuallyPaused = true;
      visibilityPause = false;
    };
    const onPlay = () => { manuallyPaused = false; };
    player.addEventListener("pause", onPause);
    player.addEventListener("play", onPlay);
    const disconnect = observeClip(player, (visible, allowAutoplay) => {
      if (!visible) {
        if (!player.paused) { visibilityPause = true; player.pause(); }
      } else if (allowAutoplay && !manuallyPaused && player.paused && !player.ended) {
        player.muted = true;
        void player.play().catch(() => {});
      }
    });
    return () => {
      disconnect?.();
      player.removeEventListener("pause", onPause);
      player.removeEventListener("play", onPlay);
    };
  }, [failed, preview, src]);
  if (failed === src) return <p className="fine" role="status">{preview ? "Video attached" : fallback
    ? <a href={fallback} target="_blank" rel="noreferrer">Watch at the publisher</a> : "This video couldn’t play."}</p>;
  return <video ref={ref} className="post-video" src={src} aria-label={label} poster={poster}
    controls playsInline preload={preview ? "metadata" : "none"} onError={() => setFailed(src)}/>;
}

const embedOrigin = "https://www.youtube-nocookie.com";

function YoutubeClip({ id, poster, title }: { id: string; poster?: string; title: string }) {
  const [mode, setMode] = useState<"visible" | "manual">();
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const visible = useRef(false);

  function tellPlayer(func: "pauseVideo" | "mute" | "playVideo") {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args: [] }), embedOrigin);
  }

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    let state: number | undefined;
    let resume = false;
    function receive(event: MessageEvent) {
      if (event.origin !== embedOrigin || event.source !== frame.current?.contentWindow || typeof event.data !== "string") return;
      try {
        const message = JSON.parse(event.data);
        if (typeof message.info?.playerState === "number") state = message.info.playerState;
        if (!visible.current && state === 1) tellPlayer("pauseVideo");
      } catch { /* Ignore non-player messages. */ }
    }
    const disconnect = observeClip(node, (inView, allowAutoplay) => {
      const entering = !visible.current && inView;
      if (visible.current && !inView) resume = state === undefined || state === 1 || state === 3;
      visible.current = inView;
      if (!inView) tellPlayer("pauseVideo");
      else if (allowAutoplay) {
        setMode((current) => current ?? "visible");
        if (entering && resume) { tellPlayer("mute"); tellPlayer("playVideo"); }
      }
    });
    window.addEventListener("message", receive);
    return () => { disconnect?.(); window.removeEventListener("message", receive); };
  }, [id]);

  const params = mode ? new URLSearchParams({ autoplay: "1", mute: mode === "visible" ? "1" : "0", playsinline: "1", rel: "0",
    enablejsapi: "1", origin: window.location.origin }) : null;
  return <div className="publisher-embed" ref={container}>
    {params ? <iframe ref={frame} title={title} src={`${embedOrigin}/embed/${encodeURIComponent(id)}?${params}`}
      onLoad={() => {
        frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", channel: "widget" }), embedOrigin);
        if (!visible.current) tellPlayer("pauseVideo");
      }} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen
      sandbox="allow-scripts allow-same-origin allow-presentation" referrerPolicy="strict-origin-when-cross-origin"/>
      : <button type="button" aria-label={`Play video: ${title}`} onClick={() => { visible.current = true; setMode("manual"); }}>
        {poster && <Photo src={poster} alt=""/>}<span><Play size={24} fill="currentColor" aria-hidden="true"/></span>
      </button>}
  </div>;
}

export function PublisherVideo({ video, poster, title, article }: { video: StoryVideo; poster?: string; title: string; article: string }) {
  const cover = video.poster ?? poster;
  return video.kind === "file" ? <div className="publisher-file-video">
    <Video src={video.url} poster={cover} label={title} fallback={article}/>
  </div> : <YoutubeClip key={video.id} id={video.id} poster={cover} title={title}/>;
}
