// ElevenLabs voice: speech-to-text (Scribe), text-to-speech, voice list.
// The API key stays in the main process; the renderer only gets audio bytes / text.
const EL = 'https://api.elevenlabs.io/v1';

function key(settings) {
  if (!settings.elevenApiKey) throw new Error('ElevenLabs API key is not set (Settings → Voice).');
  return settings.elevenApiKey;
}

async function check(res) {
  if (res.ok) return res;
  let detail = '';
  try { const j = await res.json(); detail = j.detail?.message || j.detail?.status || JSON.stringify(j.detail || j); } catch { detail = await res.text().catch(() => ''); }
  throw new Error(`ElevenLabs ${res.status}: ${String(detail).slice(0, 300)}`);
}

async function stt(settings, buffer, mime) {
  const fd = new FormData();
  const ext = mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm';
  fd.append('file', new Blob([buffer], { type: mime }), `speech.${ext}`);
  fd.append('model_id', settings.elevenSttModel || 'scribe_v1');
  if (settings.voiceLanguage) fd.append('language_code', settings.voiceLanguage);
  const res = await check(await fetch(`${EL}/speech-to-text`, { method: 'POST', headers: { 'xi-api-key': key(settings) }, body: fd }));
  const j = await res.json();
  return (j.text || '').trim();
}

async function voices(settings) {
  const res = await check(await fetch(`${EL}/voices`, { headers: { 'xi-api-key': key(settings) } }));
  const j = await res.json();
  return (j.voices || []).map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels || {} }));
}

// Markdown → speakable text.
function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' (код в чате) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'ссылка')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_>#|]/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, 2500);
}

async function tts(settings, text, voiceId) {
  let vid = voiceId || settings.elevenVoiceId;
  if (!vid) {
    const list = await voices(settings);
    if (!list.length) throw new Error('No ElevenLabs voices on this account');
    vid = list[0].id;
  }
  const res = await check(await fetch(`${EL}/text-to-speech/${encodeURIComponent(vid)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key(settings), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text: speakable(text), model_id: settings.elevenModel || 'eleven_flash_v2_5' }),
  }));
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { stt, tts, voices, speakable };
