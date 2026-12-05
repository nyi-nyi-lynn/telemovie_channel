import { strict as assert } from "node:assert";
import { test } from "node:test";
import { buildEncodedMovieUrl, encodeMovieSlug } from "../services/movie-url.service.js";
import { generateMovieSynopsis } from "../services/gemini.service.js";
import { getMovieDetails, searchMovies } from "../services/tmdb.service.js";

test("encodes ASCII slugs as unpadded base64url", () => {
  assert.equal(encodeMovieSlug("crazy-rich-asians-2018"), "Y3JhenktcmljaC1hc2lhbnMtMjAxOA");
  assert.doesNotMatch(encodeMovieSlug("crazy-rich-asians-2018"), /[+/=]/);
});

test("encodes Unicode slugs using UTF-8 bytes", () => {
  const encoded = encodeMovieSlug("မြန်မာ-ရုပ်ရှင်");
  assert.equal(encoded, "4YCZ4YC84YCU4YC64YCZ4YCsLeGAm-GAr-GAleGAuuGAm-GAvuGAhOGAug");
  assert.doesNotMatch(encoded, /[+/=]/);
});

test("builds the fixed Viewer Bot deep link from the final slug", () => {
  const result = buildEncodedMovieUrl("https://example.com/watch/crazy-rich-asians-2018?ref=bot#movie");
  assert.equal(
    result,
    "https://t.me/lynx_movie_store_bot?start=Y3JhenktcmljaC1hc2lhbnMtMjAxOA=="
  );
});

test("ignores source URL query/fragment and rejects invalid paths", () => {
  assert.equal(
    buildEncodedMovieUrl("https://example.com/watch/မြန်မာ/?ref=bot#movie"),
    "https://t.me/lynx_movie_store_bot?start=4YCZ4YC84YCU4YC64YCZ4YCs"
  );
  assert.throws(() => buildEncodedMovieUrl("https://example.com/"), /final path segment/);
  assert.throws(() => buildEncodedMovieUrl("ftp://example.com/movie"), /HTTP or HTTPS/);
});

function response(data, ok = true, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("TMDB search and details validate and normalize responses", async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname.endsWith("/search/movie")) {
      return response({ results: [{ id: 11, title: "Crazy Rich Asians", release_date: "2018-08-15", poster_path: "/poster.jpg" }] });
    }
    return response({ id: 11, title: "Crazy Rich Asians", release_date: "2018-08-15", poster_path: "/poster.jpg", runtime: 121, vote_average: 7.0, overview: "A story.", genres: [{ name: "Comedy" }] });
  };

  const results = await searchMovies("Crazy Rich Asians", "test-key", { fetchImpl });
  const details = await getMovieDetails(11, "test-key", { fetchImpl });

  assert.equal(results[0].year, "2018");
  assert.equal(details.runtime, 121);
  assert.deepEqual(details.genres, ["Comedy"]);
  assert.deepEqual(calls, ["/3/search/movie", "/3/movie/11"]);
});

test("Gemini empty output falls back to null for the workflow", async () => {
  const result = await generateMovieSynopsis({ apiKey: "test-key", model: "test-model", prompt: "write" }, {
    fetchImpl: async () => response({ candidates: [] })
  });

  assert.equal(result, null);
});
