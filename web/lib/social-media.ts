export const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export const maxImageBytes = 384 * 1024;
export const mediaId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function mediaUrl(id: string) {
  return "/api/account?image=" + encodeURIComponent(id);
}
