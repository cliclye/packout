const { net } = require('electron');

// url -> { etag, data }. TBA answers 304 for unchanged data, which is free for rate limits.
const tbaCache = new Map();

/** Blue Alliance v3 GET. Runs in the main process so the API key never hits CORS rules. */
async function fetchBlueAlliance(endpoint, apiKey) {
  if (!apiKey) return { status: 401, error: 'Add your Blue Alliance API key in Settings.' };
  const url = `https://www.thebluealliance.com/api/v3${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
  const cached = tbaCache.get(url);
  try {
    const headers = { 'X-TBA-Auth-Key': apiKey, 'User-Agent': 'Packout-Desktop' };
    if (cached && cached.etag) headers['If-None-Match'] = cached.etag;
    const res = await net.fetch(url, { headers });
    if (res.status === 304 && cached) return { status: 200, data: cached.data, cached: true };
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* leave as text */
    }
    if (!res.ok) {
      const msg = res.status === 401 ? 'Blue Alliance rejected the API key.' : res.status === 404 ? 'Blue Alliance has no data for that yet.' : `Blue Alliance returned HTTP ${res.status}.`;
      return { status: res.status, error: msg, data };
    }
    const etag = res.headers.get('etag');
    if (etag) tbaCache.set(url, { etag, data });
    return { status: res.status, data };
  } catch (e) {
    // Offline: fall back to whatever we last saw.
    if (cached) return { status: 200, data: cached.data, cached: true, stale: true };
    return { status: 0, error: `Could not reach Blue Alliance: ${e.message}` };
  }
}

/** YouTube video title via oEmbed (no API key needed). Lets the user verify a TBA-supplied link before downloading. */
async function fetchVideoTitle(videoId) {
  if (!/^[\w-]{6,20}$/.test(String(videoId || ''))) return { error: 'Invalid video id.' };
  try {
    const target = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const res = await net.fetch(`https://www.youtube.com/oembed?url=${target}&format=json`, { headers: { 'User-Agent': 'Packout-Desktop' } });
    if (!res.ok) return { error: res.status === 404 || res.status === 401 ? 'Video unavailable or private.' : `YouTube returned HTTP ${res.status}.` };
    const body = await res.json();
    return { title: body.title || '', author: body.author_name || '' };
  } catch (e) {
    return { error: `Could not reach YouTube: ${e.message}` };
  }
}

/** FRC Nexus v1 GET (queuing status and match timing). Key goes in the Nexus-Api-Key header. */
async function fetchNexus(endpoint, apiKey) {
  if (!apiKey) return { status: 401, error: 'Add your Nexus API key in Settings.' };
  const url = `https://frc.nexus/api/v1${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
  try {
    const res = await net.fetch(url, { headers: { 'Nexus-Api-Key': apiKey, 'User-Agent': 'Packout-Desktop' } });
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* leave as text */
    }
    if (!res.ok) {
      const msg = res.status === 401 ? 'Add your Nexus API key in Settings.'
        : res.status === 403 ? 'Nexus rejected the API key. Check it at frc.nexus/api.'
        : res.status === 404 ? 'Nexus has no data for this event.'
        : `Nexus returned HTTP ${res.status}.`;
      return { status: res.status, error: msg, data };
    }
    return { status: res.status, data };
  } catch (e) {
    return { status: 0, error: `Could not reach Nexus: ${e.message}` };
  }
}

/**
 * One-shot chat completion for the picklist assistant. Messages are
 * [{role:'user'|'assistant', content}]. Done in main: Anthropic's API rejects
 * browser-origin requests and we don't want keys in the renderer's network log.
 */
async function chat({ provider, apiKey, model, system, messages }) {
  if (!apiKey) return { error: 'Add an API key in Settings → Picklist Assistant.' };
  try {
    let res;
    if (provider === 'anthropic') {
      res = await net.fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: 1200, system, messages }),
      });
    } else {
      res = await net.fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...messages] }),
      });
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = body?.error?.message || `HTTP ${res.status}`;
      return { error: `${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}: ${detail}` };
    }
    const text = provider === 'anthropic' ? body.content?.map((c) => c.text || '').join('') : body.choices?.[0]?.message?.content;
    return text ? { text } : { error: 'The model returned an empty response.' };
  } catch (e) {
    return { error: `Request failed: ${e.message}` };
  }
}

module.exports = { fetchBlueAlliance, fetchNexus, fetchVideoTitle, chat };
