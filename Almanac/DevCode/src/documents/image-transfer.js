// Avoid the intermediate array of boxed numbers for large pasted images.
export function decodeImage(url) {
  const comma = url.indexOf(',');
  const type = url.slice(5, comma - ';base64'.length);
  const data = url.slice(comma + 1);
  if (Uint8Array.fromBase64) return new Blob([Uint8Array.fromBase64(data)], { type });
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type });
}
