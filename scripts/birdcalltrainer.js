const STATS_KEY = 'birdcalltrainer.stats.v1';
const SELECTION_KEY = 'birdcalltrainer.selection.v1';

// localStorage can be missing or throw (private mode, blocked storage) - the app must still work without it
function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) { /* ignore */ }
}

function getRandomIntInclusive(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// "https://creativecommons.org/licenses/by-nc/4.0/" -> "CC BY-NC 4.0"
function licenceName(url) {
  const match = /licenses\/([a-z-]+)\/([\d.]+)/i.exec(url || '');
  return match ? 'CC ' + match[1].toUpperCase() + ' ' + match[2] : 'Licence';
}

function soundModel(soundData) {
  // the Howl lives in this closure rather than on the (reactive) model so Alpine doesn't proxy it
  let howl = null;

  return {
    label: soundData.label,
    file: soundData.file,
    volume: soundData.initialVolume ?? 1,
    attribution: soundData.attribution,
    licence: licenceName(soundData.attribution && soundData.attribution.licenseUrl),
    status: 'idle',     // idle | loading | ready | error
    playing: false,
    wantToPlay: false,  // so a sound that finishes loading after the user moved on doesn't start playing

    init() {
      const self = this;
      howl = new Howl({
        src: [this.file],
        loop: true,
        volume: this.volume,
        preload: false,     // only download a recording when it's first needed
        onload() {
          self.status = 'ready';
          if (self.wantToPlay) howl.play();
        },
        onloaderror() {
          self.status = 'error';
          self.wantToPlay = false;
        },
        onplay() { self.playing = true; },
        onstop() { self.playing = false; },
        onpause() { self.playing = false; },
      });
    },

    play() {
      this.wantToPlay = true;
      if (this.status === 'idle' || this.status === 'error') {
        this.status = 'loading';
        howl.load();
      } else if (this.status === 'ready' && !howl.playing()) {
        howl.play();
      }
    },

    stop() {
      this.wantToPlay = false;
      if (howl) howl.stop();
      this.playing = false;
    },
  };
}

function birdModel(birdData, selected) {
  const sounds = birdData.sounds.map(soundModel);
  return {
    label: birdData.label,
    sounds: sounds,
    selected: selected,
    // start at a random recording so you don't always hear the same one first
    lastPlayedIndex: getRandomIntInclusive(0, sounds.length - 1),

    nextSound() {
      this.lastPlayedIndex = (this.lastPlayedIndex + 1) % this.sounds.length;
      return this.sounds[this.lastPlayedIndex];
    },

    init() {
      this.sounds.forEach(s => s.init());
    },
  };
}

function pageModel() {
  const savedSelection = loadJson(SELECTION_KEY, null);

  return {
    birds: soundsConfiguration.map(c => birdModel(c, savedSelection ? savedSelection.includes(c.label) : true)),
    screen: 'setup',      // setup | quiz
    phase: 'idle',        // idle | listening | answered
    roundBirds: [],
    currentBird: null,
    currentSound: null,
    chosenBird: null,
    stats: loadJson(STATS_KEY, {}),   // { [birdLabel]: { correct, incorrect } }
    streak: 0,

    init() {
      this.birds.forEach(b => b.init());
    },

    // ---------- setup ----------
    get selectedBirds() {
      return this.birds.filter(b => b.selected);
    },
    get canStart() {
      return this.selectedBirds.length >= 2;
    },
    toggleBird(bird) {
      bird.selected = !bird.selected;
      saveJson(SELECTION_KEY, this.selectedBirds.map(b => b.label));
    },
    startQuiz() {
      if (!this.canStart) return;
      this.roundBirds = this.selectedBirds;
      this.screen = 'quiz';
      this.nextCall();
    },
    backToSetup() {
      this.stopCurrent();
      this.screen = 'setup';
      this.phase = 'idle';
      this.currentBird = null;
      this.currentSound = null;
    },

    // ---------- playback ----------
    get isLoading() {
      return !!this.currentSound && this.currentSound.status === 'loading' && this.currentSound.wantToPlay;
    },
    get isPlaying() {
      return !!this.currentSound && this.currentSound.playing;
    },
    get playLabel() {
      if (this.isLoading) return 'Loading call…';
      if (this.isPlaying) return 'Playing (tap to stop)';
      return this.phase === 'answered' ? 'Play that call again' : 'Play the call';
    },
    stopCurrent() {
      if (this.currentSound) this.currentSound.stop();
    },
    togglePlayback() {
      if (!this.currentSound) return;
      if (this.isPlaying || this.isLoading) this.currentSound.stop();
      else this.currentSound.play();
    },
    nextCall() {
      this.stopCurrent();
      const bird = this.roundBirds[getRandomIntInclusive(0, this.roundBirds.length - 1)];
      this.currentBird = bird;
      this.currentSound = bird.nextSound();
      this.chosenBird = null;
      this.phase = 'listening';
      this.currentSound.play();
    },

    // ---------- answering ----------
    get wasCorrect() {
      return !!this.chosenBird && this.chosenBird.label === this.currentBird.label;
    },
    answer(bird) {
      if (this.phase !== 'listening') return;
      this.chosenBird = bird;
      this.phase = 'answered';
      this.stopCurrent();

      const label = this.currentBird.label;
      const entry = this.stats[label] || { correct: 0, incorrect: 0 };
      if (this.wasCorrect) {
        entry.correct++;
        this.streak++;
      } else {
        entry.incorrect++;
        this.streak = 0;
      }
      this.stats[label] = entry;
      saveJson(STATS_KEY, this.stats);
    },
    answerClass(bird) {
      if (this.phase !== 'answered') return '';
      if (bird.label === this.currentBird.label) return 'is-correct';
      if (bird.label === this.chosenBird.label) return 'is-wrong';
      return 'is-dim';
    },
    answerMark(bird) {
      const cls = this.answerClass(bird);
      return cls === 'is-correct' ? '✓' : cls === 'is-wrong' ? '✗' : '';
    },

    // ---------- stats ----------
    get statRows() {
      return this.birds
        .filter(b => this.stats[b.label])
        .map(b => ({ label: b.label, ...this.stats[b.label] }));
    },
    get totalCorrect() {
      return Object.values(this.stats).reduce((sum, s) => sum + s.correct, 0);
    },
    get totalAttempts() {
      return Object.values(this.stats).reduce((sum, s) => sum + s.correct + s.incorrect, 0);
    },
    percent(part, whole) {
      return whole ? Math.round((part / whole) * 100) : 0;
    },
    resetStats() {
      if (!confirm('Reset all your progress?')) return;
      this.stats = {};
      this.streak = 0;
      saveJson(STATS_KEY, this.stats);
    },

    // ---------- keyboard ----------
    onKey(e) {
      if (this.screen !== 'quiz' || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SUMMARY' || tag === 'A') return;

      if (e.key === ' ') {
        e.preventDefault();
        // drop focus so the space keyup doesn't also "click" whichever button was focused
        if (tag === 'BUTTON') e.target.blur();
        if (this.phase === 'answered') this.nextCall();
        else this.togglePlayback();
        return;
      }

      const n = parseInt(e.key, 10);
      if (this.phase === 'listening' && n >= 1 && n <= this.roundBirds.length) {
        e.preventDefault();
        this.answer(this.roundBirds[n - 1]);
      }
    },
  };
}
