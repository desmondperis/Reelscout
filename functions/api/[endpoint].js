export async function onRequest({ request, params, env }) {
  const endpoint = String(params.endpoint || "");

  if (endpoint === "filmography") {
    const name = (new URL(request.url).searchParams.get("name") || "").trim();
    const key = env?.TMDB_API_KEY;
    if (!name || name.length > 100) return Response.json({ movies: [], error: "Enter a valid name." }, { status: 400 });
    if (!key) return Response.json({ movies: [], error: "TMDB API key is not configured on the server." }, { status: 503 });
    try {
      const headers = { "Accept": "application/json" };
      const searchUrl = new URL("https://api.themoviedb.org/3/search/person");
      searchUrl.search = new URLSearchParams({ api_key: key, query: name, include_adult: "false", page: "1" });
      const searchResponse = await fetch(searchUrl, { headers, signal: AbortSignal.timeout(12000) });
      if (!searchResponse.ok) throw new Error("TMDB person search failed: " + searchResponse.status);
      const people = (await searchResponse.json()).results || [];
      if (!people.length) return Response.json({ person: name, movies: [], message: "No matching person was found in TMDB." }, { headers: { "Cache-Control": "public, max-age=1800" } });
      const normalized = value => String(value || "").normalize("NFKD").replace(/[^a-z0-9]/gi, "").toLowerCase();
      const person = people.find(p => normalized(p.name) === normalized(name)) || people[0];
      const creditsUrl = new URL("https://api.themoviedb.org/3/person/" + encodeURIComponent(person.id) + "/movie_credits");
      creditsUrl.search = new URLSearchParams({ api_key: key });
      const creditsResponse = await fetch(creditsUrl, { headers, signal: AbortSignal.timeout(15000) });
      if (!creditsResponse.ok) throw new Error("TMDB credits lookup failed: " + creditsResponse.status);
      const credits = await creditsResponse.json();
      const merged = new Map();
      for (const item of credits.cast || []) {
        if (!item.id || !item.title) continue;
        merged.set(item.id, { id: item.id, title: item.title, year: (item.release_date || "").slice(0, 4), role: "Cast", poster_path: item.poster_path || null, overview: item.overview || "", popularity: item.popularity || 0 });
      }
      for (const item of credits.crew || []) {
        if (!item.id || !item.title) continue;
        const existing = merged.get(item.id);
        const job = item.job || "Crew";
        const isDirector = job.toLowerCase() === "director";
        if (existing) existing.role = isDirector ? "Director & Cast" : existing.role;
        else merged.set(item.id, { id: item.id, title: item.title, year: (item.release_date || "").slice(0, 4), role: isDirector ? "Director" : job, poster_path: item.poster_path || null, overview: item.overview || "", popularity: item.popularity || 0 });
      }
      const movies = [...merged.values()].sort((x, y) => (y.year || "").localeCompare(x.year || "") || y.popularity - x.popularity);
      return Response.json({ person: person.name, personId: person.id, profile_path: person.profile_path || null, movies }, { headers: { "Cache-Control": "public, max-age=1800, s-maxage=3600" } });
    } catch (error) {
      return Response.json({ movies: [], error: "TMDB filmography lookup failed. Please try again." }, { status: 502 });
    }
  }

  if (endpoint === "subtitles" && request.method === "GET") {
    const key = env?.OPENSUBTITLES_API_KEY;
    if (!key) return Response.json({ error:"OpenSubtitles API key is not configured." }, { status:503 });
    const incoming = new URL(request.url);
    const params = new URLSearchParams();
    for (const field of ["imdb_id","query","languages","type","year","order_by","order_direction"]) {
      const value = incoming.searchParams.get(field);
      if (value) params.set(field,value);
    }
    if (!params.has("imdb_id") && !params.has("query")) return Response.json({ error:"A movie title or IMDb ID is required." }, { status:400 });
    try {
      const response = await fetch("https://api.opensubtitles.com/api/v1/subtitles?"+params.toString(), {
        headers:{ "Api-Key":key, "User-Agent":"ReelScout v1.0", "Accept":"application/json" },
        signal:AbortSignal.timeout(15000)
      });
      const data = await response.json();
      return Response.json(data,{status:response.status,headers:{"Cache-Control":"no-store"}});
    } catch (error) { return Response.json({error:"OpenSubtitles could not be reached."},{status:502}); }
  }

  if (endpoint === "subtitle-download" && request.method === "POST") {
    const key = env?.OPENSUBTITLES_API_KEY;
    if (!key) return Response.json({ error:"OpenSubtitles API key is not configured." }, { status:503 });
    try {
      const body = await request.json();
      if (!body?.file_id) return Response.json({error:"Subtitle file ID is required."},{status:400});
      const response = await fetch("https://api.opensubtitles.com/api/v1/download",{
        method:"POST",
        headers:{ "Api-Key":key, "User-Agent":"ReelScout v1.0", "Accept":"application/json", "Content-Type":"application/json" },
        body:JSON.stringify({file_id:Number(body.file_id)}),
        signal:AbortSignal.timeout(15000)
      });
      const data=await response.json();
      return Response.json(data,{status:response.status,headers:{"Cache-Control":"no-store"}});
    } catch(error){return Response.json({error:"Subtitle download could not be started."},{status:502});}
  }
  const allowed = new Set(["list_movies", "movie_details"]);
  if (!allowed.has(endpoint)) {
    return Response.json({ status: "error", status_message: "Unknown API endpoint" }, { status: 404 });
  }

  const incoming = new URL(request.url);
  const bases = [
    "https://movies-api.accel.li/api/v2/",
    "https://yts.pw/api/v2/",
    "https://yts.lt/api/v2/"
  ];
  let lastError = "The movie data provider is unavailable.";
  for (const base of bases) {
    try {
      const target = new URL(endpoint + ".json", base);
      for (const [key, value] of incoming.searchParams) target.searchParams.set(key, value);
      const upstream = await fetch(target.toString(), {
        headers: { "Accept": "application/json", "User-Agent": "ReelScout/1.0" },
        signal: AbortSignal.timeout(10000)
      });
      if (!upstream.ok) {
        lastError = "Movie provider returned HTTP " + upstream.status;
        continue;
      }
      const data = await upstream.json();
      if (data && data.status === "ok") {
        return Response.json(data, {
          headers: { "Cache-Control": "public, max-age=60, s-maxage=120" }
        });
      }
      lastError = data?.status_message || "Invalid response from movie provider.";
    } catch (error) {
      lastError = error?.name === "TimeoutError" ? "Movie provider timed out." : "Could not reach movie provider.";
    }
  }
  return Response.json({ status: "error", status_message: lastError }, { status: 502 });
}