import { safeLog } from "./security.service.js";

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_TIMEOUT_MS = 10_000;

function validateResponse(data, operation) {
  if (!data || typeof data !== "object") {
    throw new Error(`Invalid TMDB response for ${operation}`);
  }
  return data;
}

async function tmdbRequest(path, apiKey, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || TMDB_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const url = new URL(`${TMDB_BASE_URL}${path}`);
  url.searchParams.set("api_key", apiKey);

  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });

    if (!response.ok) {
      safeLog("tmdb_http_failure", { status: response.status });
      throw new Error("TMDB request failed");
    }

    return await response.json();
  } catch (error) {
    safeLog("tmdb_request_failed", {
      errorType: controller.signal.aborted ? "TimeoutError" : (error?.name || "TMDBError")
    });
    throw new Error("TMDB request failed");
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeCandidate(movie) {
  return {
    id: Number(movie?.id),
    title: typeof movie?.title === "string" ? movie.title.trim() : "",
    releaseDate: typeof movie?.release_date === "string" ? movie.release_date : "",
    year: movie?.release_date?.slice(0, 4) || "",
    posterPath: typeof movie?.poster_path === "string" ? movie.poster_path : "",
    overview: typeof movie?.overview === "string" ? movie.overview.trim() : "",
    voteAverage: Number.isFinite(Number(movie?.vote_average)) ? Number(movie.vote_average) : null
  };
}

export async function searchMovies(query, apiKey, options = {}) {
  const params = new URLSearchParams({
    language: "en-US",
    include_adult: "false",
    page: "1",
    query
  });
  const response = validateResponse(
    await tmdbRequest(`/search/movie?${params.toString()}`, apiKey, options),
    "search"
  );

  if (!Array.isArray(response.results)) return [];

  return response.results
    .map(normalizeCandidate)
    .filter(movie => Number.isSafeInteger(movie.id) && movie.id > 0 && movie.title)
    .slice(0, 5);
}

export async function getMovieDetails(movieId, apiKey, options = {}) {
  if (!Number.isSafeInteger(Number(movieId)) || Number(movieId) <= 0) {
    throw new Error("Invalid TMDB movie ID");
  }

  const response = validateResponse(
    await tmdbRequest(`/movie/${Number(movieId)}?language=en-US`, apiKey, options),
    "details"
  );

  const movie = normalizeCandidate(response);
  return {
    ...movie,
    genres: Array.isArray(response.genres)
      ? response.genres.filter(item => item?.name).map(item => item.name)
      : [],
    runtime: Number.isFinite(Number(response.runtime)) && Number(response.runtime) > 0
      ? Number(response.runtime)
      : null,
    originalOverview: movie.overview
  };
}

export function getTmdbPosterUrl(posterPath) {
  return posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : null;
}
