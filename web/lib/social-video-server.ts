import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { maxImageBytes, maxVideoBytes, maxVideoSeconds } from "./social-media.ts";

export type SocialVideo = { bytes: Uint8Array; poster: Uint8Array };
const execute = promisify(execFile);
const capture = { maxBuffer: 64 * 1024, windowsHide: true };
const invalidVideo = `Choose a playable MP4, MOV or WebM video up to 3 MB and ${maxVideoSeconds} seconds.`;
let processing = false;

export async function prepareSocialVideo(value: unknown): Promise<SocialVideo | { error: string; status: number }> {
  if (typeof value !== "string" || value.length > Math.ceil(maxVideoBytes / 3) * 4 + 32) return { error: invalidVideo, status: 400 };
  const encoded = /^data:video\/(mp4|quicktime|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!encoded || encoded[2].length % 4 !== 0) return { error: invalidVideo, status: 400 };
  const input = Buffer.from(encoded[2], "base64");
  if (!input.length || input.length > maxVideoBytes) return { error: invalidVideo, status: 400 };
  if (processing) return { error: "Video processing is busy. Try posting again in a moment.", status: 503 };

  processing = true;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "odds-video-"));
    const src = join(directory, "input");
    const dst = join(directory, "video.mp4");
    const cover = join(directory, "cover.webp");
    await writeFile(src, input);
    // Force a single container demuxer and disable external track references.
    const format = encoded[1] === "webm" ? ["-f", "matroska"] : ["-f", "mov", "-enable_drefs", "0"];
    const source = ["-protocol_whitelist", "file", ...format, src];
    const probe = await execute("ffprobe", ["-v", "error", "-select_streams", "V:0",
      "-show_entries", "stream=width,height:format=duration", "-of", "json", ...source], { ...capture, timeout: 4_000 });
    const { format: metadata, streams } = JSON.parse(probe.stdout);
    const seconds = Number(metadata?.duration);
    const { width, height } = streams?.[0] ?? {};
    if (!(seconds > 0 && seconds <= maxVideoSeconds + 0.05) ||
        !(width > 0 && width <= 4096 && height > 0 && height <= 4096 && width * height <= 4096 * 2160)) {
      return { error: invalidVideo, status: 400 };
    }
    await execute("ffmpeg", ["-v", "error", "-nostdin", "-xerror", "-max_alloc", "67108864", "-filter_threads", "1",
      "-threads", "2", ...source.slice(0, -1), "-i", src,
      "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
      "-t", String(maxVideoSeconds), "-vf", "scale=w='min(960,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-fpsmax", "30",
      "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-threads", "2", "-crf", "24",
      "-maxrate", "600k", "-bufsize", "600k", "-c:a", "aac", "-ac", "2", "-b:a", "64k", "-movflags", "+faststart", dst,
      "-map", "0:V:0", "-map_metadata", "-1", "-vf", "scale=w='min(640,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease",
      "-frames:v", "1", "-c:v", "libwebp", cover], { ...capture, timeout: 20_000 });
    const [video, poster] = await Promise.all([stat(dst), stat(cover)]);
    if (!video.size || video.size > maxVideoBytes || !poster.size || poster.size > maxImageBytes) return { error: invalidVideo, status: 400 };
    return { bytes: await readFile(dst), poster: await readFile(cover) };
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT"
      ? { error: "Video processing is unavailable. Try again later.", status: 503 }
      : { error: invalidVideo, status: 400 };
  } finally {
    processing = false;
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export function videoRange(header: string | null, size: number) {
  if (header === null) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d{1,12})?-(\d{1,12})?$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}
