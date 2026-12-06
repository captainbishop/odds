"use client";

import { useRef, useState } from "react";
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

export function Photo({ src, alt, className = "" }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState<string>();
  if (failed === src) return null;
  return <img className={className} src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setFailed(src)}/>;
}

export function Video({ src, label, poster, preview, fallback }: {
  src: string; label: string; poster?: string; preview?: boolean; fallback?: string;
}) {
  const [failed, setFailed] = useState<string>();
  if (failed === src) return <p className="fine" role="status">{preview ? "Video attached" : fallback
    ? <a href={fallback} target="_blank" rel="noreferrer">Watch at the publisher</a> : "This video couldn’t play."}</p>;
  return <video className="post-video" src={src} aria-label={label} poster={poster}
    controls playsInline preload={preview ? "metadata" : "none"} onError={() => setFailed(src)}/>;
}

export function PublisherVideo({ video, poster, title, article }: { video: StoryVideo; poster?: string; title: string; article: string }) {
  const [started, setStarted] = useState(false);
  const cover = video.poster ?? poster;
  if (video.kind === "file") return <div className="publisher-file-video">
    <Video src={video.url} poster={cover} label={title} fallback={article}/>
  </div>;
  return <div className="publisher-embed">
    {started ? <iframe title={title} src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=1&rel=0`}
      allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen
      sandbox="allow-scripts allow-same-origin allow-presentation" referrerPolicy="strict-origin-when-cross-origin"/>
      : <button type="button" aria-label={`Play video: ${title}`} onClick={() => setStarted(true)}>
        {cover && <Photo src={cover} alt=""/>}<span><Play size={24} fill="currentColor" aria-hidden="true"/></span>
      </button>}
  </div>;
}
