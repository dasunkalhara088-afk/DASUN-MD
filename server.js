 import express from "express";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || "";

// Optional API key check
app.use("/api", (req, res, next) => {
  if (!API_KEY) return next();
  const key = req.headers["x-api-key"] || req.query.apikey;
  if (key !== API_KEY) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  next();
});

app.get("/", (req, res) => {
  res.json({ ok: true, service: "song-download-api" });
});

// 1. Song search + resolver endpoint
app.get("/api/song", async (req, res) => {
  const q = (req.query.q || "").trim();
  if (!q) {
    return res.status(400).json({ ok: false, error: "Missing ?q= song name" });
  }

  try {
    // Step A: Search metadata (example using iTunes Search API)
    const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&limit=1`;
    const r = await fetch(searchUrl, { signal: AbortSignal.timeout(10000) });
    const data = await r.json();
    const item = data.results?.[0];

    if (!item) {
      return res.status(404).json({ ok: false, error: "Song not found" });
    }

    // Step B: If you have an external/self-hosted audio resolver, attach its URL here
    let audioUrl = null;
    if (process.env.AUDIO_RESOLVER_URL) {
      const resolveRes = await fetch(
        `${process.env.AUDIO_RESOLVER_URL}?q=${encodeURIComponent(`${item.artistName} ${item.trackName}`)}`,
        { signal: AbortSignal.timeout(15000) }
      );
      const resolved = await resolveRes.json();
      audioUrl = resolved.audioUrl || resolved.downloadUrl || null;
    }

    const baseUrl = `${req.protocol}://${req.get("host")}`;

    return res.json({
      ok: true,
      title: item.trackName,
      artist: item.artistName,
      durationMs: item.trackTimeMillis,
      cover: item.artworkUrl100?.replace("100x100", "600x600") || null,
      // Preview is only ~30s; full track needs AUDIO_RESOLVER_URL
      previewUrl: item.previewUrl || null,
      downloadUrl: audioUrl,
      streamProxyUrl: audioUrl
        ? `${baseUrl}/api/song/stream?url=${encodeURIComponent(audioUrl)}`
        : null
    });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message });
  }
});

// 2. Audio stream / download proxy for WhatsApp bots
app.get("/api/song/stream", async (req, res) => {
  const target = (req.query.url || "").trim();
  if (!target) {
    return res.status(400).json({ ok: false, error: "Missing ?url=" });
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid URL" });
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return res.status(400).json({ ok: false, error: "Unsupported protocol" });
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(25000)
    });

    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({ ok: false, error: "Upstream audio unavailable" });
    }

    res.setHeader(
      "Content-Type",
      upstream.headers.get("content-type") || "audio/mpeg"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="song.mp3"');

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ ok: false, error: err.message });
    }
  }
});

app.listen(PORT, () => {
  console.log(`Song API running on port ${PORT}`);
});
