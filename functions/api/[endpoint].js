export async function onRequest({ request, params }) {
  const endpoint = String(params.endpoint || "");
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