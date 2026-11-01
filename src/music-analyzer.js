const bands = [
  { name: 'bass', start: 0.01, end: 0.08 },
  { name: 'mids', start: 0.08, end: 0.42 },
  { name: 'treble', start: 0.42, end: 1 },
];
const FFT_SIZE = 1024;

function fftSpectrum(samples) {
  const real = new Float32Array(FFT_SIZE);
  const imaginary = new Float32Array(FFT_SIZE);
  const sampleCount = Math.min(samples.length, FFT_SIZE);
  for (let index = 0; index < FFT_SIZE; index += 1) {
    const sampleIndex = samples.length - sampleCount + index;
    const sample = sampleIndex >= samples.length - sampleCount && sampleIndex < samples.length
      ? samples[sampleIndex]
      : 0;
    real[index] = sample * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (FFT_SIZE - 1)));
  }
  for (let index = 1, reversed = 0; index < FFT_SIZE; index += 1) {
    let bit = FFT_SIZE >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed], real[index]];
      [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const angle = (-2 * Math.PI) / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let offset = 0; offset < half; offset += 1) {
        const phase = angle * offset;
        const cosine = Math.cos(phase);
        const sine = Math.sin(phase);
        const even = start + offset;
        const odd = even + half;
        const oddReal = real[odd] * cosine - imaginary[odd] * sine;
        const oddImaginary = real[odd] * sine + imaginary[odd] * cosine;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
      }
    }
  }
  const result = new Uint8Array(FFT_SIZE / 2);
  for (let index = 0; index < result.length; index += 1) {
    const amplitude = Math.hypot(real[index], imaginary[index]) / (FFT_SIZE / 2);
    const decibels = 20 * Math.log10(amplitude + 0.000001);
    result[index] = Math.max(0, Math.min(255, Math.round(((decibels + 72) / 72) * 255)));
  }
  return result;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '00:00';
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

export function initMusicAnalyzer(containerId) {
  const container = document.getElementById(containerId);
  const canvas = document.getElementById('music-visualizer');
  const audio = document.getElementById('music-audio');
  const fileInput = document.getElementById('audio-file-input');
  const loadButton = document.getElementById('audio-load');
  const playButton = document.getElementById('audio-play');
  const systemToggle = document.getElementById('audio-system-toggle');
  const previousButton = document.getElementById('audio-previous');
  const nextButton = document.getElementById('audio-next');
  const seek = document.getElementById('audio-seek');
  const title = document.getElementById('audio-track-title');
  const time = document.getElementById('audio-track-time');
  const status = document.getElementById('audio-status');
  const idleLabel = document.getElementById('audio-idle-label');
  const context2d = canvas?.getContext('2d');
  if (!container || !canvas || !audio || !fileInput || !context2d) return;

  let audioContext = null;
  let analyzer = null;
  let source = null;
  let frequencyData = new Uint8Array(0);
  let waveformData = new Uint8Array(0);
  let systemSpectrum = new Uint8Array(FFT_SIZE / 2);
  let systemSamples = [];
  let systemCaptureActive = false;
  let localTrackSelected = false;
  let mediaState = { installed: false, player: '', title: '', artist: '', status: 'Unavailable', position: 0, duration: 0 };
  let objectUrl = null;
  let frame = 0;
  let mediaPoll = 0;

  const resize = () => {
    const rect = container.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(rect.width * ratio));
    canvas.height = Math.max(1, Math.floor(rect.height * ratio));
    context2d.setTransform(ratio, 0, 0, ratio, 0, 0);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  const setupAudio = () => {
    if (audioContext) return;
    audioContext = new AudioContext();
    analyzer = audioContext.createAnalyser();
    analyzer.fftSize = 2048;
    analyzer.smoothingTimeConstant = 0.82;
    source = audioContext.createMediaElementSource(audio);
    source.connect(analyzer);
    analyzer.connect(audioContext.destination);
    frequencyData = new Uint8Array(analyzer.frequencyBinCount);
    waveformData = new Uint8Array(analyzer.fftSize);
  };

  const updateBands = () => {
    if (analyzer && !audio.paused) analyzer.getByteFrequencyData(frequencyData);
    else if (!systemCaptureActive) return;
    const data = systemCaptureActive ? systemSpectrum : frequencyData;
    for (const band of bands) {
      const start = Math.max(1, Math.floor(data.length * band.start));
      const end = Math.max(start + 1, Math.floor(data.length * band.end));
      let total = 0;
      for (let index = start; index < end; index += 1) total += data[index];
      const level = Math.round(total / (end - start) / 2.55);
      const output = document.getElementById(`audio-${band.name}`);
      if (output) output.textContent = `${level}%`;
    }
  };

  const draw = (timestamp) => {
    frame = window.requestAnimationFrame(draw);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;

    context2d.clearRect(0, 0, width, height);
    context2d.save();
    context2d.strokeStyle = 'rgba(133, 198, 217, 0.12)';
    context2d.lineWidth = 1;
    for (let line = 1; line < 5; line += 1) {
      const y = Math.round((height * line) / 5) + 0.5;
      context2d.beginPath();
      context2d.moveTo(0, y);
      context2d.lineTo(width, y);
      context2d.stroke();
    }

    if (analyzer && !systemCaptureActive) analyzer.getByteFrequencyData(frequencyData);
    const spectrum = systemCaptureActive ? systemSpectrum : frequencyData;
    const barCount = 72;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    const centerY = height * 0.55;
    const maxBarHeight = height * 0.67;
    const idlePulse = audio.paused ? 0.09 + Math.sin(timestamp / 480) * 0.025 : 0;
    for (let bar = 0; bar < barCount; bar += 1) {
      const normalized = bar / barCount;
      const bin = Math.min(spectrum.length - 1, Math.floor(Math.pow(normalized, 1.72) * spectrum.length));
      const energy = audio.paused && !systemCaptureActive ? idlePulse : spectrum[bin] / 255;
      const barHeight = Math.max(2, energy * maxBarHeight);
      const x = bar * (barWidth + gap);
      const gradient = context2d.createLinearGradient(0, centerY - barHeight, 0, centerY + barHeight);
      gradient.addColorStop(0, '#ff7298');
      gradient.addColorStop(0.48, '#67e6d2');
      gradient.addColorStop(1, '#8a7cff');
      context2d.fillStyle = gradient;
      context2d.shadowColor = '#67e6d2';
      context2d.shadowBlur = audio.paused ? 4 : 12;
      context2d.beginPath();
      context2d.roundRect(x, centerY - barHeight, barWidth, barHeight * 2, 3);
      context2d.fill();
    }
    context2d.shadowBlur = 0;

    if ((!audio.paused || systemCaptureActive) && (waveformData.length || systemSamples.length)) {
      if (systemCaptureActive) {
        const sampleCount = Math.min(systemSamples.length, FFT_SIZE);
        waveformData = new Uint8Array(FFT_SIZE);
        for (let index = 0; index < sampleCount; index += 1) {
          waveformData[waveformData.length - sampleCount + index] = Math.max(0, Math.min(255, Math.round(128 + systemSamples[systemSamples.length - sampleCount + index] * 127)));
        }
      } else {
        analyzer.getByteTimeDomainData(waveformData);
      }
      context2d.beginPath();
      context2d.strokeStyle = 'rgba(225, 255, 250, 0.64)';
      context2d.lineWidth = 1.2;
      for (let index = 0; index < waveformData.length; index += 1) {
        const x = (index / (waveformData.length - 1)) * width;
        const y = centerY + ((waveformData[index] - 128) / 128) * height * 0.28;
        if (index === 0) context2d.moveTo(x, y);
        else context2d.lineTo(x, y);
      }
      context2d.stroke();
    }
    context2d.restore();
    updateBands();
  };
  frame = window.requestAnimationFrame(draw);

  const refreshMediaState = async () => {
    try {
      mediaState = await window.cyberSystem?.getMediaState?.() || mediaState;
    } catch {
      mediaState = { installed: false, player: '', title: '', artist: '', status: 'Unavailable', position: 0, duration: 0 };
    }
    seek.disabled = !localTrackSelected;
    if (localTrackSelected) return;
    if (mediaState.player) {
      title.textContent = mediaState.title || mediaState.playerName || 'MEDIA PLAYER';
      title.title = [mediaState.artist, mediaState.album].filter(Boolean).join(' • ');
      time.textContent = mediaState.duration > 0
        ? `${formatTime(mediaState.position)} / ${formatTime(mediaState.duration)}`
        : [mediaState.artist, mediaState.album].filter(Boolean).join(' • ') || mediaState.status.toUpperCase();
      playButton.disabled = false;
      playButton.textContent = mediaState.status === 'Playing' ? 'Ⅱ' : '▶';
      playButton.setAttribute('aria-label', mediaState.status === 'Playing' ? 'Pause music' : 'Play music');
      previousButton.disabled = false;
      nextButton.disabled = false;
    } else {
      title.textContent = systemCaptureActive ? 'DESKTOP AUDIO MIX' : 'NO TRACK DETECTED';
      title.title = '';
      time.textContent = systemCaptureActive
        ? (mediaState.installed ? 'PLAY MUSIC IN A SUPPORTED APP' : 'INSTALL PLAYERCTL FOR TRACK CONTROLS')
        : (mediaState.installed ? 'Start music in an app, then connect audio' : 'sudo pacman -S playerctl');
      playButton.disabled = true;
      playButton.textContent = '▶';
      previousButton.disabled = true;
      nextButton.disabled = true;
    }
    if (!systemCaptureActive) {
      status.textContent = mediaState.player
        ? `TRACK FOUND // ${String(mediaState.status).toUpperCase()}`
        : mediaState.installed ? 'READY // PLAY MUSIC IN AN APP' : 'PLAYERCTL NEEDED FOR TRACK CONTROLS';
    }
  };

  const toggleSystemCapture = async () => {
    if (systemCaptureActive) {
      window.cyberSystem?.stopSystemAudioCapture?.();
      systemCaptureActive = false;
      systemToggle.textContent = 'CONNECT DESKTOP';
      status.textContent = 'CAPTURE STOPPED';
      refreshMediaState();
      return;
    }
    systemToggle.disabled = true;
    systemToggle.textContent = 'CONNECTING…';
    const result = await window.cyberSystem?.startSystemAudioCapture?.();
    systemToggle.disabled = false;
    if (!result?.ok) {
      systemToggle.textContent = 'RETRY DESKTOP AUDIO';
      status.textContent = 'AUDIO CAPTURE UNAVAILABLE';
      title.textContent = result?.message || 'Could not connect to desktop audio.';
      title.title = result?.message || '';
      time.textContent = 'CHECK PIPEWIRE, THEN RETRY';
      return;
    }
    localTrackSelected = false;
    if (!audio.paused) audio.pause();
    systemCaptureActive = true;
    systemToggle.textContent = 'STOP CAPTURE';
    status.textContent = 'CAPTURING DESKTOP AUDIO';
    idleLabel.hidden = true;
    refreshMediaState();
  };

  loadButton?.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (systemCaptureActive) {
      window.cyberSystem?.stopSystemAudioCapture?.();
      systemCaptureActive = false;
      systemToggle.textContent = 'CONNECT DESKTOP';
    }
    localTrackSelected = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    audio.src = objectUrl;
    audio.load();
    title.textContent = file.name.replace(/\.[^.]+$/, '') || file.name;
    title.title = file.name;
    status.textContent = 'TRACK LOADED';
    idleLabel.hidden = true;
    playButton.disabled = false;
    seek.disabled = false;
    previousButton.disabled = true;
    nextButton.disabled = true;
    seek.value = '0';
    for (const band of bands) document.getElementById(`audio-${band.name}`).textContent = '0%';
  });

  systemToggle?.addEventListener('click', toggleSystemCapture);
  previousButton?.addEventListener('click', async () => {
    const result = await window.cyberSystem?.controlMedia?.('previous');
    if (!result?.ok) status.textContent = result?.message || 'PREVIOUS TRACK UNAVAILABLE';
    refreshMediaState();
  });
  nextButton?.addEventListener('click', async () => {
    const result = await window.cyberSystem?.controlMedia?.('next');
    if (!result?.ok) status.textContent = result?.message || 'NEXT TRACK UNAVAILABLE';
    refreshMediaState();
  });

  playButton?.addEventListener('click', async () => {
    if (localTrackSelected) {
      if (audio.paused) {
      try {
        setupAudio();
        await audioContext.resume();
        await audio.play();
      } catch {
        status.textContent = 'PLAYBACK UNAVAILABLE';
      }
      } else {
        audio.pause();
      }
      return;
    }
    const result = await window.cyberSystem?.controlMedia?.('play-pause');
    if (!result?.ok) status.textContent = result?.message || 'PLAY MUSIC IN AN APP TO ENABLE CONTROLS';
    refreshMediaState();
  });

  audio.addEventListener('play', () => {
    playButton.textContent = 'Ⅱ';
    playButton.setAttribute('aria-label', 'Pause music');
    status.textContent = 'ANALYZING LIVE';
  });
  audio.addEventListener('pause', () => {
    playButton.textContent = '▶';
    playButton.setAttribute('aria-label', 'Play music');
    if (audio.ended) status.textContent = 'TRACK COMPLETE';
    else if (audio.src && status.textContent === 'ANALYZING LIVE') status.textContent = 'PAUSED';
    for (const band of bands) document.getElementById(`audio-${band.name}`).textContent = '0%';
  });
  audio.addEventListener('ended', () => {
    playButton.textContent = '▶';
    playButton.setAttribute('aria-label', 'Play music');
    status.textContent = 'TRACK COMPLETE';
  });
  audio.addEventListener('timeupdate', () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    time.textContent = `${formatTime(audio.currentTime)} / ${formatTime(duration)}`;
    if (!seek.matches(':active')) seek.value = duration ? String(Math.round((audio.currentTime / duration) * 1000)) : '0';
  });
  audio.addEventListener('loadedmetadata', () => { seek.max = '1000'; });
  seek?.addEventListener('input', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
  });

  window.cyberSystem?.onSystemAudioFrame?.((frameData) => {
    systemSamples.push(...frameData);
    if (systemSamples.length > FFT_SIZE) systemSamples.splice(0, systemSamples.length - FFT_SIZE);
    systemSpectrum = fftSpectrum(systemSamples);
  });
  window.cyberSystem?.onSystemAudioStatus?.((state) => {
    systemCaptureActive = Boolean(state.active);
    systemToggle.textContent = systemCaptureActive ? 'STOP CAPTURE' : 'CONNECT DESKTOP';
    status.textContent = state.message || (systemCaptureActive ? 'CAPTURING DESKTOP AUDIO' : 'CAPTURE STOPPED');
    if (!systemCaptureActive) systemToggle.disabled = false;
    refreshMediaState();
  });
  refreshMediaState();
  mediaPoll = window.setInterval(refreshMediaState, 1800);

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(frame);
    observer.disconnect();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    window.clearInterval(mediaPoll);
    if (systemCaptureActive) window.cyberSystem?.stopSystemAudioCapture?.();
    audioContext?.close();
  }, { once: true });
}
