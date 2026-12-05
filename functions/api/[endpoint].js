export async function onRequest({ request, params, env }) {
  const endpoint = String(params.endpoint || "");

  if (endpoint === "filmography") {
    const name=(new URL(request.url).searchParams.get("name")||"").trim();
    if(!name||name.length>100)return Response.json({movies:[]},{status:400});
    try{
      const searchUrl=new URL("https://www.wikidata.org/w/api.php");
      searchUrl.search=new URLSearchParams({action:"wbsearchentities",search:name,language:"en",format:"json",type:"item",limit:"20"});
      const sr=await fetch(searchUrl,{headers:{"Accept":"application/json","User-Agent":"ReelScout/1.0"},signal:AbortSignal.timeout(12000)});
      if(!sr.ok)throw new Error("Wikidata person search failed");
      const candidates=(await sr.json()).search||[];
      const person=candidates.find(x=>x.label?.toLowerCase()===name.toLowerCase()&&/film director|actor|actress|screenwriter/i.test(x.description||""))
        ||candidates.find(x=>/film director|actor|actress|screenwriter/i.test(x.description||""));
      if(!person)return Response.json({person:name,movies:[],message:"No matching film professional found."},{headers:{"Cache-Control":"public,max-age=1800"}});
      const sparql=`SELECT DISTINCT ?film ?filmLabel ?date ?role WHERE {
        { ?film wdt:P57 wd:${person.id}. BIND("Director" AS ?role) }
        UNION
        { ?film wdt:P161 wd:${person.id}. BIND("Cast" AS ?role) }
        OPTIONAL { ?film wdt:P577 ?date. }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      } ORDER BY DESC(?date) LIMIT 300`;
      const url="https://query.wikidata.org/sparql?query="+encodeURIComponent(sparql)+"&format=json";
      const qr=await fetch(url,{headers:{"Accept":"application/sparql-results+json","User-Agent":"ReelScout/1.0"},signal:AbortSignal.timeout(25000)});
      if(!qr.ok)throw new Error("Wikidata filmography query failed");
      const data=await qr.json();
      const seen=new Map();
      for(const row of data.results?.bindings||[]){
        const id=row.film?.value||"";
        if(!id)continue;
        const item={id,title:row.filmLabel?.value||"Untitled",year:row.date?.value?.slice(0,4)||"",role:row.role?.value||"Film"};
        if(seen.has(id)&&seen.get(id).role!==item.role)seen.get(id).role="Director & Cast";else seen.set(id,item);
      }
      return Response.json({person:person.label,personId:person.id,movies:[...seen.values()].sort((x,y)=>(y.year||"").localeCompare(x.year||""))},{headers:{"Cache-Control":"public,max-age=1800,s-maxage=3600"}});
    }catch(error){return Response.json({movies:[],error:"Filmography provider is temporarily unavailable. Please try again."},{status:502});}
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