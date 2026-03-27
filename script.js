// Core DOM references for the audio player and controls.
const audioPlayer = document.getElementById('audioPlayer');
const playPauseButton = document.getElementById('playPauseButton');
const prevButton = document.getElementById('prevButton');
const nextButton = document.getElementById('nextButton');
const trackListEl = document.getElementById('trackList');
const trackTitleEl = document.querySelector('.track-title');
const trackArtistEl = document.querySelector('.track-artist');
const progressEl = document.getElementById('progress');
const currentTimeEl = document.getElementById('currentTime');
const durationEl = document.getElementById('duration');
const volumeEl = document.getElementById('volume');
const folderInput = document.getElementById('folderInput');

// Allowed local audio file extensions.
const allowedExtensions = ['mp3', 'wav', 'ogg', 'm4a'];

// Player state.
let tracks = [];
let currentIndex = 0;
let isSeeking = false;
let objectUrls = [];

// Convert seconds to a MM:SS string for display.
function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${minutes}:${secs}`;
}

// Highlight the currently selected track in the playlist.
function updateActiveTrack() {
    const items = trackListEl.querySelectorAll('li');
    items.forEach((item, idx) => {
        item.classList.toggle('active', idx === currentIndex);
    });
}

// Enable or disable controls depending on whether tracks exist.
function updateControlsState() {
    const disabled = tracks.length === 0;
    playPauseButton.disabled = disabled;
    prevButton.disabled = disabled;
    nextButton.disabled = disabled;
}

// Load a track by index and update the UI accordingly.
function loadTrack(index) {
    if (tracks.length === 0) return;

    currentIndex = (index + tracks.length) % tracks.length;
    const track = tracks[currentIndex];

    audioPlayer.src = track.url;
    trackTitleEl.textContent = track.title;
    trackArtistEl.textContent = track.artist || '';

    // Reset the progress display when loading a new track.
    playPauseButton.textContent = '▶';
    playPauseButton.setAttribute('aria-label', 'Play');
    progressEl.value = 0;
    currentTimeEl.textContent = '0:00';
    durationEl.textContent = '0:00';

    updateActiveTrack();
}

// Toggle playback state between play and pause.
function playPause() {
    if (!tracks.length) return;

    if (audioPlayer.paused) {
        audioPlayer.play();
        playPauseButton.textContent = '⏸';
        playPauseButton.setAttribute('aria-label', 'Pause');
    } else {
        audioPlayer.pause();
        playPauseButton.textContent = '▶';
        playPauseButton.setAttribute('aria-label', 'Play');
    }
}

// Set the audio volume from the volume slider.
function setVolume(value) {
    audioPlayer.volume = value;
}

// Seek the audio to the given percent position.
function setPosition(percent) {
    if (!audioPlayer.duration || isNaN(audioPlayer.duration)) return;
    audioPlayer.currentTime = (percent / 100) * audioPlayer.duration;
}

// Advance to the next track and resume playback.
function nextTrack() {
    loadTrack(currentIndex + 1);
    audioPlayer.play();
    playPauseButton.textContent = '⏸';
    playPauseButton.setAttribute('aria-label', 'Pause');
}

// Go back to the previous track and resume playback.
function prevTrack() {
    loadTrack(currentIndex - 1);
    audioPlayer.play();
    playPauseButton.textContent = '⏸';
    playPauseButton.setAttribute('aria-label', 'Pause');
}

// Build or refresh the displayed playlist.
function buildLibrary() {
    trackListEl.innerHTML = '';

    if (!tracks.length) {
        const li = document.createElement('li');
        li.textContent = 'No tracks loaded. Click "Choose folder" to load audio files.';
        li.classList.add('empty');
        trackListEl.appendChild(li);
        return;
    }

    tracks.forEach((track, index) => {
        const li = document.createElement('li');
        li.textContent = `${track.title} — ${track.artist || 'Unknown artist'}`;
        li.addEventListener('click', () => {
            loadTrack(index);
            audioPlayer.play();
            playPauseButton.textContent = '⏸';
            playPauseButton.setAttribute('aria-label', 'Pause');
        });
        trackListEl.appendChild(li);
    });
    updateActiveTrack();
}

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

    const audioFiles = Array.from(files).filter(isAudioFile);

    tracks = audioFiles.map((file) => {
        const url = URL.createObjectURL(file);
        objectUrls.push(url);
        const title = file.name.replace(/\.[^/.]+$/, '');
        return {
            title,
            url,
        };
    });

    currentIndex = 0;
    buildLibrary();
    updateControlsState();
    loadTrack(0);
}

// Wire up the button clicks and input events.
playPauseButton.addEventListener('click', playPause);
prevButton.addEventListener('click', prevTrack);
nextButton.addEventListener('click', nextTrack);

folderInput.addEventListener('change', (event) => {
    if (!event.target.files) return;
    loadFolder(event.target.files);
});

audioPlayer.addEventListener('timeupdate', () => {
    if (!isSeeking && audioPlayer.duration) {
        const percent = (audioPlayer.currentTime / audioPlayer.duration) * 100;
        progressEl.value = percent;
        currentTimeEl.textContent = formatTime(audioPlayer.currentTime);
        durationEl.textContent = formatTime(audioPlayer.duration);
    }
});

audioPlayer.addEventListener('ended', nextTrack);

audioPlayer.addEventListener('loadedmetadata', () => {
    durationEl.textContent = formatTime(audioPlayer.duration);
});

progressEl.addEventListener('input', () => {
    isSeeking = true;
    const percent = Number(progressEl.value);
    const seekTime = audioPlayer.duration ? (percent / 100) * audioPlayer.duration : 0;
    currentTimeEl.textContent = formatTime(seekTime);
});

progressEl.addEventListener('change', () => {
    setPosition(Number(progressEl.value));
    isSeeking = false;
});

volumeEl.addEventListener('input', () => {
    setVolume(Number(volumeEl.value));
});

// Initial setup when the page loads.
buildLibrary();
updateControlsState();
setVolume(Number(volumeEl.value));
