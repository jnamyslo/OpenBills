/** Base64 (optional mit Data-URL-Präfix `data:<mime>;base64,`) zu Bytes. */
export const decodeBase64 = (content: string) =>
  Uint8Array.from(atob(content.replace(/^data:[^,]*,/, '')), c => c.charCodeAt(0));
