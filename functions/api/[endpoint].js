export async function onRequest({ request, params, env }) {
  const endpoint = String(params.endpoint || "");
  const getOnly = new Set(["catalog-search","people-search","filmography","movie-trailer","similar-movies","subtitles","list_movies","movie_details"]);
  if (getOnly.has(endpoint) && request.method !== "GET") {
    return Response.json({ error:"Method not allowed." }, { status:405, headers:{ "Allow":"GET" } });
  }
  if (endpoint === "subtitle-download" && request.method !== "POST") {
    return Response.json({ error:"Method not allowed." }, { status:405, headers:{ "Allow":"POST" } });
  }

  if (endpoint === "catalog-search") {
    const incoming = new URL(request.url);
    const q = (incoming.searchParams.get("q") || "").trim();
    const key = env?.TMDB_API_KEY;
    if (!key) return Response.json({ people: [], movies: [], error: "TMDB key is not configured." }, { status: 503 });
    if (q.length < 2 || q.length > 100) return Response.json({ people: [], movies: [] }, { status: 400 });
    try {
      const url = new URL("https://api.themoviedb.org/3/search/multi");
      url.search = new URLSearchParams({ api_key: key, query: q, include_adult: "false", page: "1" });
      const upstream = await fetch(url, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(5000) });
      if (!upstream.ok) throw new Error("TMDB search failed");
      const results = (await upstream.json()).results || [];
      const people = results.filter(x => x.media_type === "person").slice(0, 5).map(p => ({
        id:p.id, name:p.name, known_for_department:p.known_for_department, profile_path:p.profile_path,
        known_for:(p.known_for||[]).slice(0,3).map(x=>x.title||x.name).filter(Boolean)
      }));
      const movies = results.filter(x => x.media_type === "movie").slice(0, 7).map(m => ({
        id:m.id, title:m.title, year:(m.release_date||"").slice(0,4), poster_path:m.poster_path||null,
        overview:m.overview||"", vote_average:m.vote_average||0, media_type:"movie"
      }));
      return Response.json({ people, movies }, { headers: { "Cache-Control": "public, max-age=120, s-maxage=300" } });
    } catch (error) {
      return Response.json({ people: [], movies: [], error: "Search service is temporarily unavailable." }, { status: 502 });
    }
  }

  if (endpoint === "people-search" || endpoint === "filmography") {
    const incoming = new URL(request.url);
    const name = (incoming.searchParams.get("name") || incoming.searchParams.get("q") || "").trim();
    const personId = (incoming.searchParams.get("id") || "").trim();
    const key = env?.TMDB_API_KEY;
    if (!key) return Response.json({ people: [], movies: [], error: "TMDB key is not configured in the Pages Function environment." }, { status: 503 });
    if (endpoint === "people-search" && (!name || name.length > 100)) return Response.json({ people: [] }, { status: 400 });
    if (endpoint === "filmography" && !personId && (!name || name.length > 100)) return Response.json({ movies: [] }, { status: 400 });
    try {
      const headers = { "Accept": "application/json" };
      let person;
      if (personId && /^\d+$/.test(personId)) {
        const detailUrl = new URL("https://api.themoviedb.org/3/person/" + personId);
        detailUrl.search = new URLSearchParams({ api_key: key });
        const pr = await fetch(detailUrl, { headers, signal: AbortSignal.timeout(12000) });
        if (!pr.ok) throw new Error("TMDB person lookup failed");
        person = await pr.json();
      } else {
        const searchUrl = new URL("https://api.themoviedb.org/3/search/person");
        searchUrl.search = new URLSearchParams({ api_key: key, query: name, include_adult: "false", page: "1" });
        const sr = await fetch(searchUrl, { headers, signal: AbortSignal.timeout(12000) });
        if (!sr.ok) throw new Error("TMDB person search failed");
        const people = (await sr.json()).results || [];
        if (endpoint === "people-search") {
          return Response.json({ people: people.slice(0, 8).map(p => ({ id:p.id, name:p.name, known_for_department:p.known_for_department, profile_path:p.profile_path, known_for:(p.known_for||[]).slice(0,3).map(x=>x.title||x.name).filter(Boolean) })) }, { headers: { "Cache-Control": "public, max-age=300" } });
        }
        if (!people.length) return Response.json({ person:name, movies:[], message:"No matching actor or director was found." }, { headers: { "Cache-Control": "public, max-age=300" } });
        const normalized = value => String(value || "").normalize("NFKD").replace(/[^a-z0-9]/gi, "").toLowerCase();
        person = people.find(p => normalized(p.name) === normalized(name)) || people[0];
      }
      if (endpoint === "people-search") return Response.json({ people: [] });
      const creditsUrl = new URL("https://api.themoviedb.org/3/person/" + encodeURIComponent(person.id) + "/movie_credits");
      creditsUrl.search = new URLSearchParams({ api_key: key });
      const cr = await fetch(creditsUrl, { headers, signal: AbortSignal.timeout(15000) });
      if (!cr.ok) throw new Error("TMDB credits lookup failed");
      const credits = await cr.json();
      const merged = new Map();
      for (const item of credits.cast || []) {
        if (!item.id || !item.title) continue;
        merged.set(item.id, { id:item.id, title:item.title, year:(item.release_date||"").slice(0,4), role:"Cast", poster_path:item.poster_path||null, overview:item.overview||"", popularity:item.popularity||0 });
      }
      for (const item of credits.crew || []) {
        if (!item.id || !item.title) continue;
        const existing=merged.get(item.id), isDirector=(item.job||"").toLowerCase()==="director";
        if (existing) { if (isDirector) existing.role="Director & Cast"; }
        else if (isDirector) merged.set(item.id,{ id:item.id,title:item.title,year:(item.release_date||"").slice(0,4),role:"Director",poster_path:item.poster_path||null,overview:item.overview||"",popularity:item.popularity||0 });
      }
      const movies=[...merged.values()].sort((x,y)=>(y.year||"").localeCompare(x.year||"")||y.popularity-x.popularity);
      return Response.json({ person:person.name,personId:person.id,profile_path:person.profile_path||null,movies },{headers:{"Cache-Control":"public,max-age=1800,s-maxage=3600"}});
    } catch (error) {
      return Response.json({ people:[],movies:[],error:"TMDB request failed. Check the API key and try again." },{status:502});
    }
  }

  if (endpoint === "similar-movies") {
    const incoming=new URL(request.url), imdbId=(incoming.searchParams.get("imdb_id")||"").trim();
    const title=(incoming.searchParams.get("title")||"").trim().slice(0,120), year=(incoming.searchParams.get("year")||"").trim();
    const genres=(incoming.searchParams.get("genres")||"").split(",").map(v=>v.trim()).filter(v=>/^[a-z -]{2,24}$/i.test(v)).slice(0,3);
    const key=env?.TMDB_API_KEY;
    if(!key)return Response.json({movies:[],error:"TMDB key is not configured."},{status:503});
    if(!/^tt\d{5,12}$/.test(imdbId)&&!title)return Response.json({movies:[]},{status:400});
    try {
      const headers={"Accept":"application/json"}, base="https://api.themoviedb.org/3/";
      const call=async(path,params={})=>{const u=new URL(base+path);u.search=new URLSearchParams({api_key:key,...params});const r=await fetch(u,{headers,signal:AbortSignal.timeout(8000)});if(!r.ok)throw new Error("TMDB "+r.status);return r.json();};
      const norm=v=>String(v||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]/g,"");
      let match=null;
      if(/^tt\d{5,12}$/.test(imdbId)){try{const found=await call("find/"+encodeURIComponent(imdbId),{external_source:"imdb_id"});match=found.movie_results?.[0]||null;}catch(e){}}
      if(!match&&title){const results=await call("search/movie",{query:title,include_adult:"false",...(year?{year}: {})});const all=results.results||[];match=all.find(v=>norm(v.title)===norm(title))||all.find(v=>norm(v.original_title)===norm(title))||all.sort((x,y)=>Math.abs(Number((x.release_date||"").slice(0,4))-Number(year||0))-Math.abs(Number((y.release_date||"").slice(0,4))-Number(year||0)))[0]||null;if(!match&&year){const broad=await call("search/movie",{query:title,include_adult:"false"});match=(broad.results||[]).find(v=>norm(v.title)===norm(title)||norm(v.original_title)===norm(title))||null;}}
      let pools=[];
      if(match?.id){const results=await Promise.allSettled([call("movie/"+match.id+"/similar",{language:"en-US",page:"1"}),call("movie/"+match.id+"/recommendations",{language:"en-US",page:"1"})]);for(const r of results)if(r.status==="fulfilled")pools.push(...(r.value.results||[]));if(!pools.length&&Array.isArray(match.genre_ids)&&match.genre_ids.length){const d=await call("discover/movie",{with_genres:match.genre_ids.slice(0,2).join(","),sort_by:"popularity.desc",include_adult:"false",page:"1"});pools.push(...(d.results||[]));}}
      else if(genres.length){const list=await call("genre/movie/list",{language:"en-US"}),ids=[];for(const g of genres){const hit=(list.genres||[]).find(v=>norm(v.name)===norm(g));if(hit)ids.push(hit.id);}if(ids.length){const d=await call("discover/movie",{with_genres:ids.join(","),sort_by:"popularity.desc",include_adult:"false",page:"1"});pools.push(...(d.results||[]));}}
      const seen=new Set(),movies=pools.filter(v=>v?.id&&v.title&&v.poster_path&&v.id!==match?.id&&!seen.has(v.id)&&seen.add(v.id)).slice(0,20).map(v=>({id:v.id,title:v.title,year:(v.release_date||"").slice(0,4),poster_path:v.poster_path,overview:v.overview||"",vote_average:v.vote_average||0,tmdb_id:v.id}));
      return Response.json({movies,matched:!!match,source:match?"similar+recommendations":"genre-discovery"},{headers:{"Cache-Control":"public,max-age=1800,s-maxage=3600"}});
    } catch(error){return Response.json({movies:[],error:"TMDB recommendations are temporarily unavailable."},{status:502});}
  }

  if (endpoint === "movie-trailer" && request.method === "GET") {
    const incoming = new URL(request.url);
    const imdbId = (incoming.searchParams.get("imdb_id") || "").trim();
    const title = (incoming.searchParams.get("title") || "").trim();
    const year = (incoming.searchParams.get("year") || "").trim();
    const youtubeKey = env?.YOUTUBE_API_KEY;
    const tmdbKey = env?.TMDB_API_KEY;

    // Prefer the first embeddable YouTube result for the exact movie title/year.
    if (youtubeKey && title) {
      try {
        const query = [title, /^\d{4}$/.test(year) ? year : "", "official trailer"].filter(Boolean).join(" ");
        const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
        searchUrl.search = new URLSearchParams({
          key: youtubeKey,
          part: "snippet",
          q: query,
          type: "video",
          maxResults: "1",
          videoEmbeddable: "true",
          order: "relevance",
          safeSearch: "none"
        });
        const searched = await fetch(searchUrl, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(9000) });
        if (searched.ok) {
          const results = (await searched.json()).items || [];
          const videoId = results[0]?.id?.videoId;
          if (videoId) return Response.json({ trailer: videoId, name: results[0]?.snippet?.title || "", source: "youtube" }, { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } });
        }
      } catch (error) {
        // Continue to the TMDB catalogue fallback below.
      }
    }

    // TMDB fallback is useful when YouTube search is not configured or returns no embeddable result.
    if (tmdbKey) {
      try {
        const headers = { "Accept": "application/json" };
        let movieId = null;
        if (/^tt\d+$/.test(imdbId)) {
          const findUrl = new URL("https://api.themoviedb.org/3/find/" + encodeURIComponent(imdbId));
          findUrl.search = new URLSearchParams({ api_key:tmdbKey, external_source:"imdb_id" });
          const found = await fetch(findUrl, { headers, signal:AbortSignal.timeout(7000) });
          if (found.ok) movieId = (await found.json()).movie_results?.[0]?.id || null;
        }
        if (!movieId && title) {
          const searchUrl = new URL("https://api.themoviedb.org/3/search/movie");
          searchUrl.search = new URLSearchParams({ api_key:tmdbKey, query:title, year:/^\d{4}$/.test(year)?year:"", include_adult:"false" });
          const searched = await fetch(searchUrl, { headers, signal:AbortSignal.timeout(7000) });
          if (searched.ok) movieId = (await searched.json()).results?.[0]?.id || null;
        }
        if (movieId) {
          const videosUrl = new URL("https://api.themoviedb.org/3/movie/" + movieId + "/videos");
          videosUrl.search = new URLSearchParams({ api_key:tmdbKey });
          const response = await fetch(videosUrl, { headers, signal:AbortSignal.timeout(7000) });
          if (response.ok) {
            const videos = (await response.json()).results || [];
            const youtube = videos.filter(v => v.site === "YouTube" && /trailer|teaser/i.test(v.type || ""));
            youtube.sort((a,b) => Number(Boolean(b.official))-Number(Boolean(a.official)) || Number(b.type==="Trailer")-Number(a.type==="Trailer"));
            if (youtube[0]?.key) return Response.json({ trailer:youtube[0].key, name:youtube[0].name, source:"tmdb" }, { headers: { "Cache-Control":"public, max-age=3600, s-maxage=86400" } });
          }
        }
      } catch (error) {
        // Fall through to the client-side YouTube search link.
      }
    }
    return Response.json({ trailer:null, fallback:"search" }, { headers: { "Cache-Control":"public, max-age=300" } });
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
      if (!response.ok) {
        const detail = Array.isArray(data?.errors) ? data.errors.join("; ") : (data?.message || data?.error || "OpenSubtitles rejected the request.");
        return Response.json({ error:"OpenSubtitles HTTP " + response.status + ": " + detail }, { status:response.status,headers:{"Cache-Control":"no-store"} });
      }
      return Response.json(data,{headers:{"Cache-Control":"no-store"}});
    } catch (error) { return Response.json({error:"OpenSubtitles could not be reached."},{status:502}); }
  }

  if (endpoint === "subtitle-download" && request.method === "POST") {
    const key = env?.OPENSUBTITLES_API_KEY;
    if (!key) return Response.json({ error:"OpenSubtitles API key is not configured." }, { status:503 });
    try {
      const body = await request.json();
      const fileId=Number(body?.file_id);
      if (!Number.isSafeInteger(fileId)||fileId<=0) return Response.json({error:"A valid subtitle file ID is required."},{status:400});
      const response = await fetch("https://api.opensubtitles.com/api/v1/download",{
        method:"POST",
        headers:{ "Api-Key":key, "User-Agent":"ReelScout v1.0", "Accept":"application/json", "Content-Type":"application/json" },
        body:JSON.stringify({file_id:fileId,sub_format:"srt"}),
        signal:AbortSignal.timeout(15000)
      });
      const data=await response.json();
      if (!response.ok) {
        const detail = Array.isArray(data?.errors) ? data.errors.join("; ") : (data?.message || data?.error || "OpenSubtitles rejected the download.");
        return Response.json({ error:"OpenSubtitles HTTP " + response.status + ": " + detail }, { status:response.status,headers:{"Cache-Control":"no-store"} });
      }
      if(!data?.link) return Response.json({error:"OpenSubtitles did not return a download link."},{status:502});
      const downloadUrl=new URL(data.link);
      const host=downloadUrl.hostname.toLowerCase();
      if(downloadUrl.protocol!=="https:"||(host!=="opensubtitles.com"&&!host.endsWith(".opensubtitles.com"))){
        return Response.json({error:"The subtitle provider returned an invalid download address."},{status:502});
      }
      // OpenSubtitles' temporary link is a plain GET; only the app User-Agent is needed.
      const fileResponse=await fetch(downloadUrl,{headers:{"User-Agent":"ReelScout v1.0"},redirect:"follow",signal:AbortSignal.timeout(30000)});
      if(!fileResponse.ok) return Response.json({error:"OpenSubtitles file server returned HTTP "+fileResponse.status+". Please try another result."},{status:502});
      const bytes=await fileResponse.arrayBuffer();
      if(bytes.byteLength<100) return Response.json({error:"OpenSubtitles returned an incomplete file ("+bytes.byteLength+" bytes), not a usable subtitle. Please try another result."},{status:502});
      const subtitleText=new TextDecoder("utf-8",{fatal:false}).decode(bytes).replace(/^\\uFEFF/,"");
      const prefix=subtitleText.slice(0,512).trimStart().toLowerCase();
      if(prefix.startsWith("<!doctype html")||prefix.startsWith("<html")||prefix.startsWith("{")||prefix.startsWith("[")){
        return Response.json({error:"OpenSubtitles returned an error page instead of a subtitle. Please try another result."},{status:502});
      }
      // A valid SRT must contain at least one subtitle cue with a timestamp.
      if(!/\\d{2}:\\d{2}:\\d{2}[,.]\\d{3}\\s+-->\\s+\\d{2}:\\d{2}:\\d{2}[,.]\\d{3}/.test(subtitleText)){
        return Response.json({error:"The provider's response is not a valid SRT subtitle. Please choose another release."},{status:502});
      }
      const rawName=String(data.file_name||("subtitle-"+fileId+".srt")).split(/[\\/]/).pop().replace(/[\\r\\n"\\\\]/g,"").trim();
      const stem=(rawName||("subtitle-"+fileId)).replace(/\\.(srt|ass|ssa|vtt|sub|txt|smi)$/i,"");
      const filename=(stem||("subtitle-"+fileId))+".srt";
      const contentType="application/x-subrip; charset=utf-8";
      return new Response(bytes,{status:200,headers:{
        "Content-Type":contentType,
        "Content-Disposition":'attachment; filename="'+filename.replace(/[^\\x20-\\x7E]/g,"_")+'"',
        "Cache-Control":"no-store",
        "X-Content-Type-Options":"nosniff"
      }});
    } catch(error){return Response.json({error:"Subtitle download could not be started."},{status:502});}
  }
  const allowed = new Set(["list_movies", "movie_details"]);
  if (!allowed.has(endpoint)) {
    return Response.json({ status: "error", status_message: "Unknown API endpoint" }, { status: 404 });
  }

  const incoming = new URL(request.url);
  const upstreamParams = new URLSearchParams();
  if (endpoint === "list_movies") {
    const limit = Number.parseInt(incoming.searchParams.get("limit") || "20",10);
    const page = Number.parseInt(incoming.searchParams.get("page") || "1",10);
    const rating = Number.parseFloat(incoming.searchParams.get("minimum_rating") || "0");
    const year = Number.parseInt(incoming.searchParams.get("year") || "0",10);
    upstreamParams.set("limit",String(Number.isFinite(limit)?Math.min(50,Math.max(1,limit)):20));
    upstreamParams.set("page",String(Number.isFinite(page)?Math.min(10000,Math.max(1,page)):1));
    if (["title","year","rating","peers","seeds","download_count","like_count","date_added"].includes(incoming.searchParams.get("sort_by"))) upstreamParams.set("sort_by",incoming.searchParams.get("sort_by"));
    upstreamParams.set("order_by",incoming.searchParams.get("order_by")==="asc"?"asc":"desc");
    if (["480p","720p","1080p","1080p.x265","2160p","3D"].includes(incoming.searchParams.get("quality"))) upstreamParams.set("quality",incoming.searchParams.get("quality"));
    const genre=incoming.searchParams.get("genre")||"";
    if (/^[a-z -]{2,30}$/i.test(genre)) upstreamParams.set("genre",genre);
    if (Number.isFinite(rating)&&rating>=0&&rating<=9.9&&incoming.searchParams.has("minimum_rating")) upstreamParams.set("minimum_rating",String(rating));
    if (Number.isFinite(year)&&year>=1900&&year<=new Date().getFullYear()+2&&incoming.searchParams.has("year")) upstreamParams.set("year",String(year));
    const query=(incoming.searchParams.get("query_term")||"").trim().slice(0,100);
    if(query)upstreamParams.set("query_term",query);
    if(incoming.searchParams.get("with_rt_ratings")==="true")upstreamParams.set("with_rt_ratings","true");
  } else {
    const movieId=Number.parseInt(incoming.searchParams.get("movie_id")||"",10);
    if(!Number.isSafeInteger(movieId)||movieId<=0) return Response.json({status:"error",status_message:"A valid movie ID is required."},{status:400});
    upstreamParams.set("movie_id",String(movieId));
    for(const flag of ["with_images","with_cast"])if(incoming.searchParams.get(flag)==="true")upstreamParams.set(flag,"true");
  }
  const bases = [
    "https://movies-api.accel.li/api/v2/",
    "https://yts.mx/api/v2/",
    "https://yts.lt/api/v2/",
    "https://yts.am/api/v2/"
  ];
  const headers = { "Accept":"application/json", "User-Agent":"ReelScout/1.0" };
  async function fetchPage(pageNumber) {
    const params = new URLSearchParams(upstreamParams);
    params.set("page",String(pageNumber));
    const attempts = bases.map(async base => {
      const target = new URL(endpoint + ".json",base);
      for (const [key,value] of params) target.searchParams.set(key,value);
      const response = await fetch(target.toString(),{headers,signal:AbortSignal.timeout(4500)});
      if (!response.ok) {
        const error = new Error("HTTP "+response.status);
        error.status=response.status;
        throw error;
      }
      const data=await response.json();
      if(!data||data.status!=="ok") {
        const error=new Error(data?.status_message||"Invalid movie response");
        error.status=400;
        throw error;
      }
      return data;
    });
    try { return await Promise.any(attempts); }
    catch(error) {
      const reasons=error.errors||[];
      const outOfRange=reasons.length===bases.length&&reasons.every(e=>[400,404,422].includes(e.status));
      if(outOfRange) {
        const boundary=new Error("Requested page is beyond the catalogue provider's available range.");
        boundary.outOfRange=true;
        throw boundary;
      }
      throw error;
    }
  }
  const requestedPage=Number(upstreamParams.get("page")||1);
  const cacheHeaders={"Cache-Control":"public,max-age=300,s-maxage=900,stale-while-revalidate=3600"};
  async function discoverLastPage(high,currentData) {
    let low=1,lastGood=null,lastPage=0,probes=0;
    // Bound the discovery work so it cannot hold up the normal catalogue response indefinitely.
    while(low<=high&&probes<10) {
      const mid=Math.floor((low+high)/2);probes++;
      try {
        const candidate=await fetchPage(mid);
        const valid=(candidate?.data?.movies||[]).filter(m=>m&&typeof m.title==="string"&&m.title.trim()&&Number(m.id)>0);
        if(valid.length) { lastGood=candidate;lastGood.data.movies=valid;lastPage=mid;low=mid+1; }
        else high=mid-1;
      } catch(probeError) {
        if(probeError.outOfRange) high=mid-1;
        else throw probeError;
      }
    }
    if(!lastGood) throw new Error("Could not verify a populated catalogue page.");
    const limit=Number(upstreamParams.get("limit")||20);
    const actualCount=(lastPage-1)*limit+lastGood.data.movies.length;
    const beyond=requestedPage>lastPage;
    const result=beyond?lastGood:currentData;
    result.data=result.data||{};
    result.data.movies=(result.data.movies||[]).filter(m=>m&&typeof m.title==="string"&&m.title.trim()&&Number(m.id)>0);
    result.data.movie_count=actualCount;
    return Response.json({...result,page_limit:lastPage,effective_page:beyond?lastPage:requestedPage},{headers:cacheHeaders});
  }
  try {
    const data=await fetchPage(requestedPage);
    if(endpoint==="list_movies") {
      const valid=(data?.data?.movies||[]).filter(m=>m&&typeof m.title==="string"&&m.title.trim()&&Number(m.id)>0);
      data.data.movies=valid;
      // Normal browsing must remain fast. Discover the exact boundary only when a page is empty.
      if(!valid.length&&requestedPage>1) return await discoverLastPage(requestedPage-1,data);
    }
    return Response.json(data,{headers:cacheHeaders});
  } catch(error) {
    if(!error.outOfRange||endpoint!=="list_movies"||requestedPage<=1) {
      return Response.json({status:"error",status_message:"Movie providers are temporarily unavailable."},{status:502});
    }
    try { return await discoverLastPage(requestedPage-1,null); }
    catch { return Response.json({status:"error",status_message:"Could not verify the catalogue's last available page."},{status:502}); }
  }
  try {
    const data=await fetchPage(requestedPage);
    if(endpoint==="list_movies") {
      const valid=(data?.data?.movies||[]).filter(m=>m&&typeof m.title==="string"&&m.title.trim()&&Number(m.id)>0);
      if(!valid.length&&requestedPage>1) return await discoverLastPage(requestedPage-1,data);
      data.data.movies=valid;
      const reportedCount=Number(data.data.movie_count||0);
      const reportedPages=Math.max(1,Math.ceil(reportedCount/Number(upstreamParams.get("limit")||20)));
      // The provider's advertised count is inflated; verify the true end from page one.
      if(requestedPage===1&&reportedPages>1) return await discoverLastPage(reportedPages-1,data);
    }
    return Response.json(data,{headers:cacheHeaders});
  } catch(error) {
    if(!error.outOfRange||endpoint!=="list_movies"||requestedPage<=1) {
      return Response.json({status:"error",status_message:"Movie providers are temporarily unavailable."},{status:502});
    }
    try { return await discoverLastPage(requestedPage-1,null); }
    catch { return Response.json({status:"error",status_message:"Could not verify the catalogue's last available page."},{status:502}); }
  }
}