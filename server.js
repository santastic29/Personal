// server.js

// 1) Load environment variables from .env
require('dotenv').config();

// 2) Imports
const express = require('express');
const multer = require('multer');
const fetch = require('node-fetch');            // v2
const crypto = require('crypto');               // built-in
const FormData = require('form-data');

// 3) App + upload config (in-memory)
const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB
});

// 4) Helpers
function toConfidenceLabel(score) {
  if (score >= 0.8) return 'High';
  if (score >= 0.5) return 'Medium';
  return 'Low';
}

// 5) Identify route
app.post('/identify', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No audio file provided' });

    const { language, lyrics } = req.body;

    // --- ACR creds ---
    const host = process.env.ACR_HOST;             // e.g. identify-us-west-2.acrcloud.com
    const accessKey = process.env.ACR_ACCESS_KEY;
    const accessSecret = process.env.ACR_ACCESS_SECRET;

    if (!host || !accessKey || !accessSecret) {
      return res.status(500).json({ error: 'Missing ACR env vars (ACR_HOST, ACR_ACCESS_KEY, ACR_ACCESS_SECRET)' });
    }

    // --- ACR signature fields (confirm path in your ACR console if different) ---
    const httpMethod = 'POST';
    const httpUri = '/v1/identify';                // typical humming endpoint
    const dataType = 'audio';
    const signatureVersion = '1';
    const timestamp = Math.floor(Date.now() / 1000);

    const stringToSign = [httpMethod, httpUri, accessKey, dataType, signatureVersion, timestamp].join('\n');
    const signature = crypto
      .createHmac('sha1', accessSecret)
      .update(Buffer.from(stringToSign, 'utf-8'))
      .digest('base64');

    // --- Build multipart form for ACR ---
    const form = new FormData();
    form.append('sample', req.file.buffer, { filename: req.file.originalname });
    form.append('sample_bytes', String(req.file.size));
    form.append('access_key', accessKey);
    form.append('data_type', dataType);
    form.append('signature_version', signatureVersion);
    form.append('signature', signature);
    form.append('timestamp', String(timestamp));

    // Optional hints (for your own tracking — ACR ignores unknown fields)
    if (language) form.append('x_language_hint', language);
    if (lyrics) form.append('x_lyrics_hint', lyrics);

    const url = `https://${host}${httpUri}`;
    const started = Date.now();
    const r = await fetch(url, { method: 'POST', body: form });
    const j = await r.json().catch(() => ({}));
    const latency_ms = Date.now() - started;

    // --- Normalize ACR response ---
    const items = (j?.metadata?.music) || [];
    const matches = items.map(m => {
      const score = m.score ? Math.min(Math.max(m.score / 100, 0), 1) : undefined;
      return {
        title: m.title,
        artist: m.artists?.[0]?.name,
        album: m.album?.name,
        release_year: m.release_date ? parseInt(String(m.release_date).slice(0,4)) : undefined,
        confidence: score,
        confidence_label: score != null ? toConfidenceLabel(score) : undefined,
        isrc: m.external_ids?.isrc,
        spotify_url: m.external_metadata?.spotify?.track?.link,
        apple_music_url: m.external_metadata?.apple_music?.url,
        youtube_url: m.external_metadata?.youtube?.vid
          ? `https://youtube.com/watch?v=${m.external_metadata.youtube.vid}`
          : undefined
      };
    });

    // Return clean JSON
    return res.json({
      matches,
      backend: { provider: 'ACRCloud Humming', latency_ms },
      raw: process.env.DEBUG_RAW ? j : undefined  // toggle for debugging
    });

  } catch (err) {
    console.error('Identify error:', err);
    return res.status(500).json({ error: 'Recognition failed', details: String(err) });
  }
});

// Health check
app.get('/health', (_, res) => res.json({ ok: true }));

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🎵 Server listening on port ${PORT}`));
