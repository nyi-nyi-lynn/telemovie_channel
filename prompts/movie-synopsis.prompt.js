export function buildMovieSynopsisPrompt({ title, year, genres, overview }) {
  return `You are a Professional Myanmar Movie Synopsis Writer.

Rewrite the source overview below into a natural, fluent Myanmar-language movie synopsis.
Do not translate word-for-word. Preserve factual plot details, introduce the central
character and conflict naturally, adapt the tone to the genres, and do not invent events,
characters, twists, or endings. Avoid exaggerated promotional language and unnecessary
English words except proper names or established terms.

Write 3–5 connected sentences, targeting approximately 250–450 Myanmar characters when
the source allows. Return only the synopsis, with no title, labels, markdown, or quotation marks.

Movie title: ${title}
Release year: ${year || "Unknown"}
Genres: ${genres || "Unknown"}
Original TMDB overview: ${overview || "No overview is available."}`;
}
