export const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export const videoTypes = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const maxImageBytes = 384 * 1024;
export const maxVideoBytes = 3 * 1024 * 1024;
export const maxVideoSeconds = 30;
export const mediaId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export type PostMedia = { image: string } | { video: string };

export function mediaUrl(id: string, kind: "image" | "video" = "image") {
  return "/api/account?" + kind + "=" + encodeURIComponent(id);
}
