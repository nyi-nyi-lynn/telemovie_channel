export function encodeMovieSlug(slug) {
  const bytes = new TextEncoder().encode(String(slug));
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function buildEncodedMovieUrl(originalUrl) {
  let url;

  try {
    url = new URL(originalUrl);
  } catch {
    throw new Error("Invalid movie URL");
  }

  if (!(["http:", "https:"].includes(url.protocol)) || !url.hostname) {
    throw new Error("Movie URL must use HTTP or HTTPS");
  }

  const originalPath = url.pathname;
  const segments = originalPath.split("/").filter(Boolean);
  const finalSegment = segments.at(-1);

  if (!finalSegment) {
    throw new Error("Movie URL must contain a final path segment");
  }

  let decodedSlug;
  try {
    decodedSlug = decodeURIComponent(finalSegment);
  } catch {
    throw new Error("Movie URL contains an invalid path segment");
  }

  if (!decodedSlug.trim()) {
    throw new Error("Movie URL final path segment cannot be empty");
  }

  segments[segments.length - 1] = encodeMovieSlug(decodedSlug);
  url.pathname = `/${segments.join("/")}${originalPath.endsWith("/") ? "/" : ""}`;
  return url.toString();
}

export function getMovieUrlSlug(originalUrl) {
  let url;

  try {
    url = new URL(originalUrl);
  } catch {
    throw new Error("Invalid movie URL");
  }

  if (!(["http:", "https:"].includes(url.protocol)) || !url.hostname) {
    throw new Error("Movie URL must use HTTP or HTTPS");
  }

  const finalSegment = url.pathname.split("/").filter(Boolean).at(-1);
  if (!finalSegment) throw new Error("Movie URL must contain a final path segment");

  try {
    const slug = decodeURIComponent(finalSegment);
    if (!slug.trim()) throw new Error("Movie URL final path segment cannot be empty");
    return slug;
  } catch {
    throw new Error("Movie URL contains an invalid path segment");
  }
}
