// ---------- DOM references ----------
const audioPlayer = document.getElementById('audioPlayer');
const playPauseButton = document.getElementById('playPauseButton');
const prevButton = document.getElementById('prevButton');
const nextButton = document.getElementById('nextButton');
const shuffleButton = document.getElementById('shuffleButton');
const repeatButton = document.getElementById('repeatButton');
const muteButton = document.getElementById('muteButton');
const trackListEl = document.getElementById('trackList');
const trackCountEl = document.getElementById('trackCount');
const trackTitleEl = document.getElementById('trackTitle');
const titleWrapEl = document.getElementById('titleWrap');
const trackArtistEl = document.getElementById('trackArtist');
const statusEl = document.getElementById('status');
const progressEl = document.getElementById('progress');
const currentTimeEl = document.getElementById('currentTime');
const durationEl = document.getElementById('duration');
const volumeEl = document.getElementById('volume');
const folderInput = document.getElementById('folderInput');
const searchInput = document.getElementById('searchInput');
const canvas = document.getElementById('spectrum');

// Allowed local audio file extensions.
const allowedExtensions = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'opus', 'aac'];
const repeatModes = ['off', 'all', 'one'];

// ---------- Player state ----------
let tracks = [];
let currentIndex = -1;
let isSeeking = false;
let objectUrls = [];
let filterText = '';
let shuffleOn = false;
let repeatMode = 'off';

// ---------- Helpers ----------
// Convert seconds to a M:SS string for display.
function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${minutes}:${secs}`;
}

// Paint the filled part of a range input (used by CSS).
function setFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const percent = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', `${percent}%`);
}

function setStatus(text) {
    statusEl.textContent = text;
}

// Slide long titles back and forth inside the LCD.
function updateTitleScroll() {
    titleWrapEl.classList.remove('overflow');
    const shift = trackTitleEl.scrollWidth - titleWrapEl.clientWidth;
    if (shift > 4) {
        titleWrapEl.style.setProperty('--shift', `${shift}px`);
        titleWrapEl.style.setProperty('--dur', `${Math.max(6, shift / 25 + 4)}s`);
        titleWrapEl.classList.add('overflow');
    }
}

// ---------- Web Audio spectrum ----------
const BARS = 32;
let audioCtx = null;
let analyser = null;
let freqData = null;
let levels = new Float32Array(BARS);
let peaks = new Float32Array(BARS);
let rafId = 0;
let dpr = 1;
const canvasCtx = canvas.getContext('2d');

// Created lazily on the first play, because browsers require a user gesture.
function setupAudioGraph() {
    if (audioCtx) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioCtx = new AudioContextClass();
    const source = audioCtx.createMediaElementSource(audioPlayer);

    // Signal path: source -> 10 EQ bands -> (dry | reverb) -> limiter -> analyser -> speakers
    eqFilters = EQ_FREQS.map((freq, i) => {
        const filter = audioCtx.createBiquadFilter();
        filter.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
        filter.frequency.value = freq;
        filter.Q.value = 1.4;
        filter.gain.value = fx.eq[i];
        return filter;
    });
    const mixIn = audioCtx.createGain();
    dryGain = audioCtx.createGain();
    wetGain = audioCtx.createGain();
    convolver = audioCtx.createConvolver();
    const limiter = audioCtx.createDynamicsCompressor(); // keeps EQ boosts from clipping
    limiter.threshold.value = -3;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.75;

    let node = source;
    eqFilters.forEach((filter) => {
        node.connect(filter);
        node = filter;
    });
    node.connect(mixIn);
    mixIn.connect(dryGain);
    mixIn.connect(convolver);
    convolver.connect(wetGain);
    dryGain.connect(limiter);
    wetGain.connect(limiter);
    limiter.connect(analyser);
    analyser.connect(audioCtx.destination);
    freqData = new Uint8Array(analyser.frequencyBinCount);

    convolver.buffer = makeImpulse(fx.reverbSize);
    applyReverbMix();
}

function resizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    drawSpectrum();
}

function drawSpectrum() {
    const playing = analyser && !audioPlayer.paused;
    if (playing) analyser.getByteFrequencyData(freqData);

    const styles = getComputedStyle(document.documentElement);
    const lit = styles.getPropertyValue('--amber').trim() || '#ffb224';
    const hot = styles.getPropertyValue('--hot').trim() || '#ff6a3d';

    const w = canvas.width;
    const h = canvas.height;
    canvasCtx.clearRect(0, 0, w, h);

    const gap = 2 * dpr;
    const barW = (w - gap * (BARS - 1)) / BARS;
    const segH = 4 * dpr;
    const segGap = 2 * dpr;
    const segs = Math.max(1, Math.floor((h + segGap) / (segH + segGap)));
    const usableBins = freqData ? Math.floor(freqData.length * 0.75) : BARS;
    let moving = false;

    for (let i = 0; i < BARS; i++) {
        let target = 0;
        if (playing) {
            const bin = Math.floor((i / BARS) * usableBins);
            // Gentle high-frequency boost so the right side is not flat.
            target = Math.min(1, Math.pow(freqData[bin] / 255, 1.3) * (0.85 + (i / BARS) * 0.5));
        }
        // Rise fast, fall slowly.
        levels[i] += (target - levels[i]) * (target > levels[i] ? 0.5 : 0.12);
        peaks[i] = Math.max(levels[i], peaks[i] - 0.012);
        if (levels[i] > 0.005 || peaks[i] > 0.005) moving = true;

        const x = i * (barW + gap);
        const litSegs = Math.round(levels[i] * segs);
        const peakSeg = Math.round(peaks[i] * segs);

        for (let s = 0; s < segs; s++) {
            const y = h - (s + 1) * (segH + segGap) + segGap;
            const isLit = s < litSegs;
            const isPeak = s === peakSeg - 1 && peakSeg > litSegs;
            if (isLit || isPeak) {
                canvasCtx.fillStyle = s > segs * 0.8 ? hot : lit;
                canvasCtx.globalAlpha = isLit ? 1 : 0.7;
            } else {
                canvasCtx.fillStyle = lit;
                canvasCtx.globalAlpha = 0.08;
            }
            canvasCtx.fillRect(x, y, barW, segH);
        }
    }
    canvasCtx.globalAlpha = 1;

    // Keep animating while playing or while the bars are still falling.
    rafId = playing || moving ? requestAnimationFrame(drawSpectrum) : 0;
}

function startSpectrum() {
    if (!rafId) rafId = requestAnimationFrame(drawSpectrum);
}

// ---------- UI state ----------
// Enable or disable controls depending on whether tracks exist.
function updateControlsState() {
    const disabled = tracks.length === 0;
    playPauseButton.disabled = disabled;
    prevButton.disabled = disabled;
    nextButton.disabled = disabled;
    shuffleButton.disabled = disabled;
    repeatButton.disabled = disabled;
    progressEl.disabled = disabled;
}

function setPlayingUI(isPlaying) {
    playPauseButton.dataset.state = isPlaying ? 'playing' : 'paused';
    playPauseButton.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
}

// Highlight the currently selected track in the playlist.
function updateActiveTrack() {
    trackListEl.querySelectorAll('li[data-index]').forEach((item) => {
        const isActive = Number(item.dataset.index) === currentIndex;
        item.classList.toggle('active', isActive);
        if (isActive) {
            item.setAttribute('aria-current', 'true');
            item.scrollIntoView({ block: 'nearest' });
        } else {
            item.removeAttribute('aria-current');
        }
    });
}

// Build or refresh the displayed playlist (respects the search filter).
function buildLibrary() {
    trackListEl.innerHTML = '';
    trackCountEl.textContent = tracks.length ? `${tracks.length} tracks` : '';

    if (!tracks.length) {
        const li = document.createElement('li');
        li.classList.add('empty');
        li.textContent = 'No tracks yet. Choose a folder to load your music.';
        trackListEl.appendChild(li);
        return;
    }

    const query = filterText.trim().toLowerCase();
    let shown = 0;

    tracks.forEach((track, index) => {
        const haystack = `${track.title} ${track.artist}`.toLowerCase();
        if (query && !haystack.includes(query)) return;
        shown++;

        const li = document.createElement('li');
        li.dataset.index = index;

        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'row';

        const num = document.createElement('span');
        num.className = 'num';
        num.textContent = String(index + 1).padStart(2, '0');

        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = track.title;
        if (track.artist) {
            const folder = document.createElement('span');
            folder.className = 'folder';
            folder.textContent = track.artist;
            name.appendChild(folder);
        }

        row.append(num, name);
        li.appendChild(row);
        trackListEl.appendChild(li);
    });

    if (!shown) {
        const li = document.createElement('li');
        li.classList.add('empty');
        li.textContent = `No tracks match "${filterText.trim()}".`;
        trackListEl.appendChild(li);
    }
    updateActiveTrack();
}

// ---------- Playback ----------
function play() {
    setupAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    return audioPlayer.play().catch(() => {
        // Playback can be rejected (unsupported file, interrupted by a new load).
    });
}

// Load a track by index and update the UI accordingly.
function loadTrack(index, autoplay = false) {
    if (tracks.length === 0) return;

    currentIndex = (index + tracks.length) % tracks.length;
    const track = tracks[currentIndex];

    audioPlayer.src = track.url;
    applyRate(); // loading a new source resets the playback rate
    trackTitleEl.textContent = track.title;
    trackArtistEl.textContent = track.artist || 'Unknown folder';
    document.title = `${track.title} - Winamp Web Browser Application`;
    updateTitleScroll();

    // Reset the progress display when loading a new track.
    setPlayingUI(false);
    setStatus('ready');
    progressEl.value = 0;
    setFill(progressEl);
    currentTimeEl.textContent = '0:00';
    durationEl.textContent = '0:00';

    updateActiveTrack();
    if (autoplay) play();
}

// Toggle playback state between play and pause.
function playPause() {
    if (!tracks.length) return;
    if (currentIndex < 0) loadTrack(0);

    if (audioPlayer.paused) {
        play();
    } else {
        audioPlayer.pause();
    }
}

function randomIndex() {
    if (tracks.length < 2) return 0;
    let next;
    do {
        next = Math.floor(Math.random() * tracks.length);
    } while (next === currentIndex);
    return next;
}

// Advance to the next track and resume playback.
function nextTrack() {
    loadTrack(shuffleOn ? randomIndex() : currentIndex + 1, true);
}

// Restart the track if it has been playing a while, otherwise go back one.
function prevTrack() {
    if (audioPlayer.currentTime > 3) {
        audioPlayer.currentTime = 0;
        return;
    }
    loadTrack(currentIndex - 1, true);
}

// Decide what happens when a track finishes.
function handleEnded() {
    if (repeatMode === 'one') {
        audioPlayer.currentTime = 0;
        play();
        return;
    }
    const isLast = currentIndex === tracks.length - 1;
    if (repeatMode === 'off' && !shuffleOn && isLast) {
        loadTrack(0, false);
        setStatus('stopped');
        return;
    }
    nextTrack();
}

// Seek the audio to the given percent position.
function setPosition(percent) {
    if (!audioPlayer.duration || isNaN(audioPlayer.duration)) return;
    audioPlayer.currentTime = (percent / 100) * audioPlayer.duration;
}

function setVolume(value) {
    audioPlayer.volume = value;
    setFill(volumeEl);
    try {
        localStorage.setItem('player-volume', String(value));
    } catch (e) {
        // Storage can be unavailable (private mode); the volume just will not persist.
    }
}

function updateMuteButton() {
    const muted = audioPlayer.muted || audioPlayer.volume === 0;
    muteButton.dataset.muted = String(muted);
    muteButton.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
}

// ---------- Library loading ----------
// Check whether a selected file is a supported audio file.
function isAudioFile(file) {
    const extMatch = file.name.match(/\.([^.]+)$/);
    if (!extMatch) return false;
    return allowedExtensions.includes(extMatch[1].toLowerCase());
}

// Revoke any previously created object URLs to free memory.
function clearObjectUrls() {
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
    objectUrls = [];
}

// Load audio files from the selected folder input.
function loadFolder(files) {
    clearObjectUrls();
    audioPlayer.pause();

    const audioFiles = Array.from(files)
        .filter(isAudioFile)
        .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(
            b.webkitRelativePath || b.name, undefined, { numeric: true, sensitivity: 'base' }
        ));

    tracks = audioFiles.map((file) => {
        const url = URL.createObjectURL(file);
        objectUrls.push(url);
        const title = file.name.replace(/\.[^/.]+$/, '');
        // The folder the file sits in doubles as a simple "album" label.
        const parts = (file.webkitRelativePath || '').split('/');
        const folder = parts.length > 1 ? parts[parts.length - 2] : '';
        return { title, url, artist: folder };
    });

    currentIndex = -1;
    searchInput.value = '';
    filterText = '';
    buildLibrary();
    updateControlsState();

    if (tracks.length) {
        loadTrack(0);
    } else {
        trackTitleEl.textContent = 'No audio files found';
        trackArtistEl.textContent = 'Try a folder with MP3, OGG, WAV or M4A files';
        setStatus('stopped');
        updateTitleScroll();
    }
}

// ---------- Event wiring ----------
playPauseButton.addEventListener('click', playPause);
prevButton.addEventListener('click', prevTrack);
nextButton.addEventListener('click', nextTrack);

shuffleButton.addEventListener('click', () => {
    shuffleOn = !shuffleOn;
    shuffleButton.setAttribute('aria-pressed', String(shuffleOn));
});

repeatButton.addEventListener('click', () => {
    repeatMode = repeatModes[(repeatModes.indexOf(repeatMode) + 1) % repeatModes.length];
    repeatButton.dataset.mode = repeatMode;
    repeatButton.setAttribute('aria-label', `Repeat: ${repeatMode}`);
});

muteButton.addEventListener('click', () => {
    if (audioPlayer.volume === 0) {
        // Volume slider is at zero: unmuting means restoring a sensible level.
        volumeEl.value = 0.5;
        setVolume(0.5);
        audioPlayer.muted = false;
    } else {
        audioPlayer.muted = !audioPlayer.muted;
    }
    updateMuteButton();
});

folderInput.addEventListener('change', (event) => {
    if (!event.target.files || !event.target.files.length) return;
    loadFolder(event.target.files);
});

trackListEl.addEventListener('click', (event) => {
    const item = event.target.closest('li[data-index]');
    if (!item) return;
    loadTrack(Number(item.dataset.index), true);
});

searchInput.addEventListener('input', () => {
    filterText = searchInput.value;
    buildLibrary();
});

audioPlayer.addEventListener('play', () => {
    setPlayingUI(true);
    setStatus('playing');
    startSpectrum();
});

audioPlayer.addEventListener('pause', () => {
    if (audioPlayer.ended) return;
    setPlayingUI(false);
    setStatus('paused');
});

audioPlayer.addEventListener('ended', handleEnded);

audioPlayer.addEventListener('error', () => {
    if (!audioPlayer.getAttribute('src')) return;
    setPlayingUI(false);
    setStatus('error');
    trackArtistEl.textContent = 'This file could not be played';
});

audioPlayer.addEventListener('timeupdate', () => {
    if (!isSeeking && audioPlayer.duration) {
        progressEl.value = (audioPlayer.currentTime / audioPlayer.duration) * 100;
        setFill(progressEl);
        currentTimeEl.textContent = formatTime(audioPlayer.currentTime);
        durationEl.textContent = formatTime(audioPlayer.duration);
    }
});

audioPlayer.addEventListener('loadedmetadata', () => {
    durationEl.textContent = formatTime(audioPlayer.duration);
});

progressEl.addEventListener('input', () => {
    isSeeking = true;
    setFill(progressEl);
    const seekTime = audioPlayer.duration ? (Number(progressEl.value) / 100) * audioPlayer.duration : 0;
    currentTimeEl.textContent = formatTime(seekTime);
});

progressEl.addEventListener('change', () => {
    setPosition(Number(progressEl.value));
    isSeeking = false;
});

volumeEl.addEventListener('input', () => {
    audioPlayer.muted = false;
    setVolume(Number(volumeEl.value));
    updateMuteButton();
});

// Keyboard shortcuts: space = play/pause, arrows = seek/volume, Shift+arrows = prev/next.
document.addEventListener('keydown', (event) => {
    const target = event.target;
    const isRange = target.tagName === 'INPUT' && target.type === 'range';
    const typing = target.tagName === 'SELECT' || (target.tagName === 'INPUT' && !isRange);
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    // Let focused buttons and the panel toggle handle Space themselves.
    if ((target.tagName === 'BUTTON' || target.tagName === 'SUMMARY') && event.code === 'Space') return;
    if (!tracks.length) return;

    switch (event.code) {
        case 'Space':
            event.preventDefault();
            playPause();
            break;
        case 'ArrowRight':
            if (isRange) return; // sliders handle arrow keys natively
            event.preventDefault();
            if (event.shiftKey) nextTrack();
            else audioPlayer.currentTime = Math.min(audioPlayer.duration || 0, audioPlayer.currentTime + 5);
            break;
        case 'ArrowLeft':
            if (isRange) return; // sliders handle arrow keys natively
            event.preventDefault();
            if (event.shiftKey) prevTrack();
            else audioPlayer.currentTime = Math.max(0, audioPlayer.currentTime - 5);
            break;
        case 'ArrowUp':
            if (isRange) return; // sliders handle arrow keys natively
            event.preventDefault();
            volumeEl.value = Math.min(1, Number(volumeEl.value) + 0.05);
            volumeEl.dispatchEvent(new Event('input'));
            break;
        case 'ArrowDown':
            if (isRange) return; // sliders handle arrow keys natively
            event.preventDefault();
            volumeEl.value = Math.max(0, Number(volumeEl.value) - 0.05);
            volumeEl.dispatchEvent(new Event('input'));
            break;
    }
});

window.addEventListener('resize', () => {
    resizeCanvas();
    updateTitleScroll();
});

// ---------- Sound shaping: equalizer, reverb, speed ----------
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
const EQ_PRESETS = {
    flat:       [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass:       [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    treble:     [0, 0, 0, 0, 0, 0, 2, 4, 5, 6],
    vocal:      [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
    rock:       [4, 3, 2, -1, -2, -1, 2, 3, 4, 4],
    electronic: [5, 4, 1, 0, -2, 2, 1, 2, 4, 5],
    loudness:   [5, 3, 0, -1, -1, -1, 0, 2, 4, 2]
};
const REVERB_PRESETS = {
    off:       { size: 2, mix: 0 },
    room:      { size: 0.8, mix: 18 },
    hall:      { size: 2.5, mix: 28 },
    cathedral: { size: 5, mix: 38 }
};

const fx = {
    eq: new Array(EQ_FREQS.length).fill(0),
    reverbSize: 2,
    reverbMix: 0,
    speed: 1,
    keepPitch: true
};

// Audio nodes, created together with the audio graph.
let eqFilters = [];
let convolver = null;
let dryGain = null;
let wetGain = null;

const eqBandsEl = document.getElementById('eqBands');
const eqPresetEl = document.getElementById('eqPreset');
const reverbPresetEl = document.getElementById('reverbPreset');
const reverbSizeEl = document.getElementById('reverbSize');
const reverbMixEl = document.getElementById('reverbMix');
const reverbSizeOut = document.getElementById('reverbSizeOut');
const reverbMixOut = document.getElementById('reverbMixOut');
const speedEl = document.getElementById('speed');
const speedOut = document.getElementById('speedOut');
const speedPresetsEl = document.getElementById('speedPresets');
const keepPitchEl = document.getElementById('keepPitch');
const pitchNoteEl = document.getElementById('pitchNote');
const eqSliders = [];
const eqDbLabels = [];

// Build a synthetic room: stereo noise that fades out and gets darker over time.
function makeImpulse(seconds) {
    const rate = audioCtx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const preDelay = Math.floor(rate * 0.012);
    const buffer = audioCtx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let lowpassed = 0;
        for (let i = preDelay; i < length; i++) {
            const t = i / length;
            const envelope = Math.pow(1 - t, 3);
            const damping = 0.9 - 0.75 * t; // high frequencies die out first
            lowpassed += ((Math.random() * 2 - 1) - lowpassed) * damping;
            data[i] = lowpassed * envelope;
        }
    }
    return buffer;
}

// Equal-power crossfade between the dry signal and the reverb.
function applyReverbMix() {
    if (!dryGain) return;
    const m = fx.reverbMix / 100;
    const now = audioCtx.currentTime;
    dryGain.gain.setTargetAtTime(Math.cos(m * Math.PI / 2), now, 0.02);
    wetGain.gain.setTargetAtTime(Math.sin(m * Math.PI / 2), now, 0.02);
}

function applyEq() {
    if (!eqFilters.length) return;
    const now = audioCtx.currentTime;
    eqFilters.forEach((filter, i) => filter.gain.setTargetAtTime(fx.eq[i], now, 0.02));
}

// Speed with or without pitch following. Setting the default rate too, because
// the browser resets the playback rate to it whenever a new file is loaded.
function applyRate() {
    audioPlayer.defaultPlaybackRate = fx.speed;
    audioPlayer.playbackRate = fx.speed;
    audioPlayer.preservesPitch = fx.keepPitch;
    audioPlayer.mozPreservesPitch = fx.keepPitch;
    audioPlayer.webkitPreservesPitch = fx.keepPitch;
}

function matchPreset(presets, isEqual) {
    return Object.keys(presets).find((name) => isEqual(presets[name])) || 'custom';
}

function saveFx() {
    try {
        localStorage.setItem('player-fx', JSON.stringify(fx));
    } catch (e) {
        // Storage unavailable: settings just will not persist.
    }
}

// Push the current fx state into every control and readout.
function syncFxUI() {
    fx.eq.forEach((gain, i) => {
        eqSliders[i].value = gain;
        eqSliders[i].classList.toggle('is-active', gain !== 0);
        eqSliders[i].setAttribute('aria-valuetext', `${gain} decibels`);
        eqDbLabels[i].textContent = gain > 0 ? `+${gain}` : String(gain);
        eqDbLabels[i].parentElement.classList.toggle('boosted', gain > 0);
    });
    eqPresetEl.value = matchPreset(EQ_PRESETS, (p) => p.every((v, i) => v === fx.eq[i]));

    reverbSizeEl.value = fx.reverbSize;
    reverbMixEl.value = fx.reverbMix;
    reverbSizeOut.textContent = `${Number(fx.reverbSize).toFixed(1)} s`;
    reverbMixOut.textContent = `${Math.round(fx.reverbMix)}%`;
    setFill(reverbSizeEl);
    setFill(reverbMixEl);
    reverbPresetEl.value = matchPreset(
        REVERB_PRESETS,
        (p) => p.mix === Number(fx.reverbMix) && (p.mix === 0 || p.size === Number(fx.reverbSize))
    );

    speedEl.value = fx.speed;
    setFill(speedEl);
    speedOut.textContent = `${fx.speed.toFixed(2)}x`;
    keepPitchEl.checked = fx.keepPitch;
    speedPresetsEl.querySelectorAll('button').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.speed) === fx.speed);
    });

    const semitones = 12 * Math.log2(fx.speed);
    if (fx.keepPitch || Math.abs(semitones) < 0.05) {
        pitchNoteEl.textContent = 'Pitch stays the same.';
    } else {
        pitchNoteEl.textContent = `Pitch moves with speed: ${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} semitones.`;
    }
}

function setReverbSize(seconds) {
    if (!audioCtx) return;
    convolver.buffer = makeImpulse(seconds);
}

function resetFx() {
    fx.eq.fill(0);
    fx.reverbSize = REVERB_PRESETS.off.size;
    fx.reverbMix = 0;
    fx.speed = 1;
    fx.keepPitch = true;
    setReverbSize(fx.reverbSize);
    applyEq();
    applyReverbMix();
    applyRate();
    syncFxUI();
    saveFx();
}

function initFx() {
    // Restore saved settings.
    try {
        const saved = JSON.parse(localStorage.getItem('player-fx') || 'null');
        if (saved) {
            if (Array.isArray(saved.eq) && saved.eq.length === fx.eq.length) fx.eq = saved.eq.map(Number);
            if (Number.isFinite(saved.reverbSize)) fx.reverbSize = saved.reverbSize;
            if (Number.isFinite(saved.reverbMix)) fx.reverbMix = saved.reverbMix;
            if (Number.isFinite(saved.speed)) fx.speed = saved.speed;
            if (typeof saved.keepPitch === 'boolean') fx.keepPitch = saved.keepPitch;
        }
    } catch (e) {
        // Ignore unreadable settings.
    }

    // Build the ten equalizer faders.
    EQ_FREQS.forEach((freq, i) => {
        const band = document.createElement('div');
        band.className = 'eq-band';

        const db = document.createElement('span');
        db.className = 'db';

        const wrap = document.createElement('div');
        wrap.className = 'eq-slider';
        const input = document.createElement('input');
        input.type = 'range';
        input.min = -12;
        input.max = 12;
        input.step = 1;
        input.value = 0;
        input.setAttribute('aria-label', `${EQ_LABELS[i]} Hz`);
        input.addEventListener('input', () => {
            setupAudioGraph(); // creating the graph needs a user gesture; this is one
            fx.eq[i] = Number(input.value);
            applyEq();
            syncFxUI();
            saveFx();
        });
        input.addEventListener('dblclick', () => {
            fx.eq[i] = 0;
            applyEq();
            syncFxUI();
            saveFx();
        });
        wrap.appendChild(input);

        const label = document.createElement('span');
        label.className = 'freq';
        label.textContent = EQ_LABELS[i];

        band.append(db, wrap, label);
        eqBandsEl.appendChild(band);
        eqSliders.push(input);
        eqDbLabels.push(db);
    });

    eqPresetEl.addEventListener('change', () => {
        if (!EQ_PRESETS[eqPresetEl.value]) return;
        setupAudioGraph();
        fx.eq = EQ_PRESETS[eqPresetEl.value].slice();
        applyEq();
        syncFxUI();
        saveFx();
    });

    reverbPresetEl.addEventListener('change', () => {
        const preset = REVERB_PRESETS[reverbPresetEl.value];
        if (!preset) return;
        setupAudioGraph();
        fx.reverbSize = preset.size;
        fx.reverbMix = preset.mix;
        setReverbSize(fx.reverbSize);
        applyReverbMix();
        syncFxUI();
        saveFx();
    });

    // Size only regenerates the room when released (it is a heavier operation).
    reverbSizeEl.addEventListener('input', () => {
        fx.reverbSize = Number(reverbSizeEl.value);
        reverbSizeOut.textContent = `${fx.reverbSize.toFixed(1)} s`;
        setFill(reverbSizeEl);
    });
    reverbSizeEl.addEventListener('change', () => {
        setupAudioGraph();
        setReverbSize(fx.reverbSize);
        syncFxUI();
        saveFx();
    });

    reverbMixEl.addEventListener('input', () => {
        setupAudioGraph();
        fx.reverbMix = Number(reverbMixEl.value);
        applyReverbMix();
        syncFxUI();
        saveFx();
    });

    speedEl.addEventListener('input', () => {
        fx.speed = Number(speedEl.value);
        applyRate();
        syncFxUI();
        saveFx();
    });

    speedPresetsEl.addEventListener('click', (event) => {
        const btn = event.target.closest('button[data-speed]');
        if (!btn) return;
        fx.speed = Number(btn.dataset.speed);
        applyRate();
        syncFxUI();
        saveFx();
    });

    keepPitchEl.addEventListener('change', () => {
        fx.keepPitch = keepPitchEl.checked;
        applyRate();
        syncFxUI();
        saveFx();
    });

    document.getElementById('speedReset').addEventListener('click', () => {
        fx.speed = 1;
        applyRate();
        syncFxUI();
        saveFx();
    });

    document.getElementById('fxResetAll').addEventListener('click', resetFx);

    applyRate();
    syncFxUI();
}

// ---------- Initial setup ----------
try {
    const saved = localStorage.getItem('player-volume');
    if (saved !== null && !Number.isNaN(Number(saved))) volumeEl.value = saved;
} catch (e) {
    // Ignore: storage unavailable.
}

initFx();
buildLibrary();
updateControlsState();
setVolume(Number(volumeEl.value));
updateMuteButton();
setFill(progressEl);
// Fonts change text width, so measure the canvas and title once layout settles.
resizeCanvas();
if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
        resizeCanvas();
        updateTitleScroll();
    });
}
