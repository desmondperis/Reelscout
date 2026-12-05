export async function onRequest({ request, params }) {
  const endpoint = String(params.endpoint || "");

  if (endpoint === "filmography") {
    const incoming = new URL(request.url);
    const name = (incoming.searchParams.get("name") || "").trim();
    if (!name || name.length > 100) return Response.json({ movies: [] }, { status: 400 });
    try {
      const searchUrl = new URL("https://www.wikidata.org/w/api.php");
      searchUrl.search = new URLSearchParams({ action: "wbsearchentities", search: name, language: "en", format: "json", type: "item", limit: "5" });
      const searchResponse = await fetch(searchUrl, { headers: { "Accept": "application/json", "User-Agent": "ReelScout/1.0" } });
      if (!searchResponse.ok) throw new Error("Wikidata search unavailable");
      const searchData = await searchResponse.json();
      const person = (searchData.search || []).find(item => /human|actor|actress|film director/i.test(item.description || ""));
      if (!person) return Response.json({ movies: [] }, { headers: { "Cache-Control": "public, max-age=3600" } });
      const sparql = 'SELECT ?film ?filmLabel ?date ?role WHERE { { ?film wdt:P161 wd:' + person.id + ' . BIND("Cast" AS ?role) } UNION { ?film wdt:P57 wd:' + person.id + ' . BIND("Director" AS ?role) } OPTIONAL { ?film wdt:P577 ?date . } SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } ORDER BY DESC(?date) LIMIT 1000';
      const queryUrl = "https://query.wikidata.org/sparql?query=" + encodeURIComponent(sparql) + "&format=json";
      const queryResponse = await fetch(queryUrl, { headers: { "Accept": "application/sparql-results+json", "User-Agent": "ReelScout/1.0" } });
      if (!queryResponse.ok) throw new Error("Filmography provider unavailable");
      const queryData = await queryResponse.json();
      const movies = (queryData.results?.bindings || []).map(row => ({
        title: row.filmLabel?.value || "Untitled",
        year: row.date?.value ? row.date.value.slice(0, 4) : "",
        role: row.role?.value || "Film",
        url: row.film?.value || ""
      }));
      return Response.json({ person: person.label, movies }, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
    } catch (error) {
      return Response.json({ movies: [], error: "Filmography is temporarily unavailable." }, { status: 502 });
    }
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