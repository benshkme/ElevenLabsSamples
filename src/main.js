import { KalturaAvatarSession } from '@unisphere/models-sdk-js';
import { Mp3Encoder } from '@breezystack/lamejs';

// ─── Constants ────────────────────────────────────────────────────────────────

const SENTENCE = "Hello! It's great to meet you—I'm here to make your experience smooth and enjoyable.";
const BASE_URL  = 'https://api.avatar.us.kaltura.ai/v1/avatar-session';

// ─── DOM ──────────────────────────────────────────────────────────────────────

const setupView       = document.getElementById('setup-view');
const progressView    = document.getElementById('progress-view');
const ksInput         = document.getElementById('ks-input');
const avatarIdInput   = document.getElementById('avatar-id-input');
const voiceIdsInput   = document.getElementById('voice-ids-input');
const generateBtn     = document.getElementById('generate-btn');
const progressSummary = document.getElementById('progress-summary');
const progressFill    = document.getElementById('progress-bar-fill');
const voiceListEl     = document.getElementById('voice-list');
const backBtn         = document.getElementById('back-btn');
const hiddenContainer = document.getElementById('hidden-container');

// Show the sentence in the preview box
document.getElementById('sentence-preview').textContent = `"${SENTENCE}"`;

// ─── Setup ────────────────────────────────────────────────────────────────────

generateBtn.addEventListener('click', () => {
  const ks       = ksInput.value.trim();
  const avatarId = avatarIdInput.value.trim();
  const raw      = voiceIdsInput.value.trim();

  if (!ks)       { alert('Kaltura Session (KS) is required.'); return; }
  if (!avatarId) { alert('Avatar ID is required.'); return; }
  if (!raw)      { alert('Enter at least one Voice ID.'); return; }

  const allIds   = raw.split('\n').map(s => s.trim()).filter(Boolean);
  const voiceIds = allIds.filter(id => !id.startsWith('eself-'));
  const skipped  = allIds.length - voiceIds.length;

  if (voiceIds.length === 0) {
    alert('No valid voice IDs found — eself- voices are not supported.');
    return;
  }

  startGeneration(ks, avatarId, voiceIds, skipped);
});

backBtn.addEventListener('click', () => {
  progressView.style.display  = 'none';
  setupView.style.display     = 'block';
  backBtn.style.display       = 'none';
  voiceListEl.innerHTML       = '';
  progressFill.style.width    = '0%';
  progressSummary.textContent = 'Starting…';
});

// ─── Generation orchestrator ──────────────────────────────────────────────────

async function startGeneration(ks, avatarId, voiceIds, skippedCount) {
  setupView.style.display    = 'none';
  progressView.style.display = 'block';

  // Build voice list items
  const items = voiceIds.map(id => {
    const li = document.createElement('li');
    li.className = 'voice-item pending';
    li.innerHTML = `
      <span class="vi-icon">⏳</span>
      <span class="vi-id">${id}</span>
      <span class="vi-status">Pending</span>`;
    voiceListEl.appendChild(li);
    return { id, li };
  });

  if (skippedCount > 0) {
    const li = document.createElement('li');
    li.className = 'voice-item skipped';
    li.innerHTML = `<span class="vi-icon">⚠️</span><span class="vi-id">${skippedCount} eself- voice(s) skipped (not supported)</span><span class="vi-status"></span>`;
    voiceListEl.appendChild(li);
  }

  let completed = 0;
  let failed    = 0;

  for (let i = 0; i < items.length; i++) {
    const { id, li } = items[i];
    progressSummary.textContent = `Processing ${i + 1} of ${voiceIds.length}: ${id}`;
    setItem(li, 'processing', '⟳', 'Connecting…');

    try {
      await generateSample(id, ks, avatarId, (status) => setItem(li, 'processing', '⟳', status));
      setItem(li, 'done', '✓', 'Downloaded');
      completed++;
    } catch (err) {
      console.error(`[${id}] failed:`, err);
      setItem(li, 'error', '✗', err.message || 'Unknown error');
      failed++;
    }

    progressFill.style.width = `${((i + 1) / voiceIds.length) * 100}%`;

    // Small gap between voices to avoid hammering the API
    if (i < voiceIds.length - 1) await sleep(1500);
  }

  const parts = [`Done! ${completed} sample(s) downloaded`];
  if (failed    > 0) parts.push(`${failed} failed`);
  if (skippedCount > 0) parts.push(`${skippedCount} skipped`);
  progressSummary.textContent = parts.join(' · ') + '.';
  backBtn.style.display = 'inline-flex';
}

function setItem(li, state, icon, status) {
  li.className = `voice-item ${state}`;
  li.querySelector('.vi-icon').textContent   = icon;
  li.querySelector('.vi-status').textContent = status;
}

// ─── Core sample generation ───────────────────────────────────────────────────

function generateSample(voiceId, ks, avatarId, onStatus) {
  return new Promise((resolve, reject) => {
    hiddenContainer.innerHTML = '';

    const session     = new KalturaAvatarSession(ks, { baseUrl: BASE_URL });
    const audioChunks = [];
    let recorder          = null;
    let recordingStarted  = false;
    let fallbackTimer     = null;
    let finished          = false;

    // Hard timeout for the whole operation
    const masterTimer = setTimeout(() => fail(new Error('Timeout (90s)')), 90_000);

    function finish(mp3Blob) {
      if (finished) return;
      finished = true;
      clearTimeout(masterTimer);
      clearTimeout(fallbackTimer);
      downloadBlob(mp3Blob, `${voiceId}.mp3`);
      cleanup(session).then(resolve).catch(resolve);
    }

    function fail(err) {
      if (finished) return;
      finished = true;
      clearTimeout(masterTimer);
      clearTimeout(fallbackTimer);
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (_) {}
      }
      cleanup(session).then(() => reject(err)).catch(() => reject(err));
    }

    function stopAndConvert() {
      if (!recorder || recorder.state === 'inactive' || finished) return;
      onStatus('Converting to MP3…');
      recorder.onstop = async () => {
        try {
          const blob = new Blob(audioChunks, { type: recorder.mimeType || 'audio/webm' });
          const mp3  = await convertToMp3(blob);
          finish(mp3);
        } catch (err) {
          fail(err);
        }
      };
      recorder.stop();
    }

    // ── Event handlers ────────────────────────────────────────────────────────

    session.on('connectionChange', async (rawState) => {
      if (String(rawState).toUpperCase() !== 'CONNECTED') return;
      if (recordingStarted) return;
      recordingStarted = true;

      // Poll briefly for the video element's srcObject (SDK sets it on connection)
      let videoEl = null;
      for (let attempt = 0; attempt < 30; attempt++) {
        videoEl = hiddenContainer.querySelector('video');
        if (videoEl?.srcObject) break;
        await sleep(100);
      }

      if (!videoEl?.srcObject) {
        fail(new Error('No audio stream after WebRTC connected'));
        return;
      }

      const audioTracks = videoEl.srcObject.getAudioTracks();
      if (audioTracks.length === 0) {
        fail(new Error('No audio tracks in stream'));
        return;
      }

      const mimeType  = getAudioMimeType();
      const audioStream = new MediaStream(audioTracks);
      recorder = new MediaRecorder(audioStream, mimeType ? { mimeType } : {});
      recorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
      recorder.start(100);

      // Small buffer so recorder is fully rolling before speech begins
      await sleep(300);

      onStatus('Speaking…');
      try {
        await session.sayText(SENTENCE);
      } catch (err) {
        fail(err);
      }
    });

    session.on('speakingStart', () => {
      // Fallback: the sentence is ~8s at normal pace; allow 25s before forcing stop
      fallbackTimer = setTimeout(() => stopAndConvert(), 25_000);
    });

    session.on('speakingEnd', () => {
      clearTimeout(fallbackTimer);
      // Short buffer to capture the tail of the audio
      setTimeout(() => stopAndConvert(), 400);
    });

    session.on('stateChange', (state) => {
      if (String(state).toUpperCase() === 'ERROR') fail(new Error('Session error'));
    });

    session.on('error', (err) => fail(err));

    // ── Start ─────────────────────────────────────────────────────────────────

    onStatus('Connecting…');
    session.createSession({ avatarId, voiceId, videoContainerId: 'hidden-container' })
      .catch(fail);
  });
}

async function cleanup(session) {
  try { await session.endSession(); } catch (_) {}
}

// ─── Audio helpers ────────────────────────────────────────────────────────────

function getAudioMimeType() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/ogg'];
  return types.find(t => MediaRecorder.isTypeSupported(t)) || null;
}

async function convertToMp3(audioBlob) {
  const arrayBuffer = await audioBlob.arrayBuffer();
  const audioCtx    = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 44100 });
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
  await audioCtx.close();

  const encoder = new Mp3Encoder(1, audioBuffer.sampleRate, 128);
  const pcm     = audioBuffer.getChannelData(0);
  const int16   = new Int16Array(pcm.length);

  for (let i = 0; i < pcm.length; i++) {
    const s   = Math.max(-1, Math.min(1, pcm[i]));
    int16[i]  = s < 0 ? s * 32768 : s * 32767;
  }

  const mp3Parts  = [];
  const blockSize = 1152;

  for (let i = 0; i < int16.length; i += blockSize) {
    const buf = encoder.encodeBuffer(int16.subarray(i, i + blockSize));
    if (buf.length > 0) mp3Parts.push(new Uint8Array(buf));
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) mp3Parts.push(new Uint8Array(flushed));

  return new Blob(mp3Parts, { type: 'audio/mpeg' });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
