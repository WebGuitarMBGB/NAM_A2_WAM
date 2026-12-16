// External transport bridge between Fretwork's StudioPlayer and alphaTab 1.9 (TA2).
// StudioPlayer is the single audio clock (seconds); alphaTab receives milliseconds
// via IExternalMediaHandler and api.player.output.updatePosition().

export class TabExternalSync {
  constructor({
    player,
    api = null,
    isVisible = () => true,
    requestFrame = (cb) => globalThis.requestAnimationFrame(cb),
    cancelFrame = (id) => globalThis.cancelAnimationFrame(id),
    onTick = null,
  } = {}) {
    this.player = player;
    this.api = api;
    this.isVisible = isVisible;
    this.requestFrame = requestFrame;
    this.cancelFrame = cancelFrame;
    this.onTick = onTick;

    this.rafId = null;
    this.destroyed = false;
    this.scoreReady = false;
    this.syncingFromStudio = false;
    this.syncingFromAlphaTab = false;
    this.lastPushedMs = null;
    this.playbackRate = 1;
    this.masterVolume = 1;

    this.handler = this.createMediaHandler();
    this.onPlayerStateChange = () => this.handleStudioStateChange();
    this.player?.addEventListener?.('statechange', this.onPlayerStateChange);
  }

  createMediaHandler() {
    const self = this;
    return {
      get backingTrackDuration() {
        return Math.max(0, Math.round((self.player?.duration || 0) * 1000));
      },
      get playbackRate() {
        return self.playbackRate;
      },
      set playbackRate(value) {
        // TA2 supports speed 1 only.
        self.playbackRate = Number.isFinite(value) && value > 0 ? 1 : 1;
      },
      get masterVolume() {
        return self.masterVolume;
      },
      set masterVolume(value) {
        self.masterVolume = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
      },
      play() {
        if (self.destroyed || self.syncingFromStudio || !self.player) return;
        self.syncingFromAlphaTab = true;
        try {
          if (!self.player.playing) self.player.play();
        } finally {
          self.syncingFromAlphaTab = false;
        }
      },
      pause() {
        if (self.destroyed || self.syncingFromStudio || !self.player) return;
        // Ignore unsolicited pause emitted by alphaTab when Studio plays/seeks past a shorter score's end.
        if (self.lastStudioPushAt && (Date.now() - self.lastStudioPushAt) < 150 && self.lastPushedMs > 0) return;
        self.syncingFromAlphaTab = true;
        try {
          if (self.player.playing) self.player.pause();
        } finally {
          self.syncingFromAlphaTab = false;
        }
      },
      seekTo(timeMs) {
        if (self.destroyed || self.syncingFromStudio || !self.player) return;
        if (!Number.isFinite(timeMs)) return;
        // Ignore unsolicited backward clamp/rewind emitted by alphaTab right after Studio seeks past score end.
        if (self.lastStudioPushAt && (Date.now() - self.lastStudioPushAt) < 150 && self.lastPushedMs !== null && timeMs < self.lastPushedMs) return;
        const seconds = Math.max(0, timeMs / 1000);
        self.syncingFromAlphaTab = true;
        try {
          self.player.seek(seconds);
          self.pushPositionMs(Math.round(seconds * 1000), {force: true});
        } finally {
          self.syncingFromAlphaTab = false;
        }
      },
    };
  }

  attachApi(api) {
    this.api = api;
    this.bindOutputHandler();
    this.handleStudioStateChange();
  }

  bindOutputHandler() {
    const output = this.api?.player?.output;
    if (output && 'handler' in output) {
      output.handler = this.handler;
    } else if (output) {
      output.handler = this.handler;
    }
  }

  setScoreReady(ready) {
    this.scoreReady = Boolean(ready);
    if (this.scoreReady) {
      this.bindOutputHandler();
      this.pushCurrentPosition({force: true});
      this.syncLoopState();
    } else {
      this.stopTracking();
    }
  }

  setVisible(visible) {
    this.isVisible = () => Boolean(visible);
    if (visible) {
      this.pushCurrentPosition({force: true});
      this.syncLoopState();
    } else {
      this.stopTracking();
    }
  }

  applySyncPoints(score, flatSyncPoints) {
    if (!score || !this.api || !Array.isArray(flatSyncPoints) || !flatSyncPoints.length) return false;
    score.applyFlatSyncPoints(flatSyncPoints);
    if (typeof this.api.updateSyncPoints === 'function') {
      this.api.updateSyncPoints();
    }
    this.pushCurrentPosition({force: true});
    return true;
  }

  handleStudioStateChange() {
    if (this.destroyed || !this.player) return;
    this.bindOutputHandler();

    const playing = Boolean(this.player.playing);
    const waiting = Boolean(this.player.waiting);

    // Push immediate position update (handles Stop, Seek, A/B loop jumps, and Pause).
    this.pushCurrentPosition({force: true});

    if (this.api && this.scoreReady && !this.syncingFromAlphaTab) {
      this.syncingFromStudio = true;
      try {
        if ('playbackRange' in this.api && this.api.playbackRange) {
          this.api.playbackRange = null;
        }
        if (playing && !waiting && this.isVisible()) {
          if (typeof this.api.play === 'function' && this.api.playerState !== 1) {
            this.api.play();
          }
          // Re-push Studio position AFTER api.play() so alphaTab never starts from a stale internal position.
          this.pushCurrentPosition({force: true});
        } else if (!playing || waiting) {
          if (typeof this.api.pause === 'function' && this.api.playerState === 1) {
            this.api.pause();
          }
        }
      } catch {
        // Ignore if alphaTab player is still initializing.
      } finally {
        this.syncingFromStudio = false;
      }
    }

    this.syncLoopState();
  }

  shouldTrack() {
    return !this.destroyed
      && Boolean(this.player)
      && Boolean(this.api)
      && this.scoreReady
      && Boolean(this.isVisible())
      && Boolean(this.player.playing)
      && !Boolean(this.player.waiting);
  }

  syncLoopState() {
    if (this.shouldTrack()) {
      if (this.rafId === null) this.scheduleNextFrame();
    } else {
      this.stopTracking();
    }
  }

  scheduleNextFrame() {
    if (this.destroyed) return;
    this.rafId = this.requestFrame(() => {
      this.rafId = null;
      if (!this.shouldTrack()) return;
      this.pushCurrentPosition({force: false});
      this.scheduleNextFrame();
    });
  }

  stopTracking() {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
  }

  pushCurrentPosition({force = false} = {}) {
    if (this.destroyed || !this.player || !this.api || !this.scoreReady) return;
    const posSec = Math.max(0, Number(this.player.position) || 0);
    const timeMs = Math.round(posSec * 1000);
    this.pushPositionMs(timeMs, {force});
  }

  pushPositionMs(timeMs, {force = false} = {}) {
    const output = this.api?.player?.output;
    if (!output || typeof output.updatePosition !== 'function') return;
    // Always push on force, on backward jump (A/B loop wrap or seek), or when changed.
    if (!force && this.lastPushedMs !== null && timeMs === this.lastPushedMs) return;
    this.lastPushedMs = timeMs;
    const prevSyncing = this.syncingFromStudio;
    this.syncingFromStudio = true;
    this.lastStudioPushAt = Date.now();
    try {
      output.updatePosition(timeMs);
    } catch {
      // Ignore transient alphaTab player init errors.
    } finally {
      this.syncingFromStudio = prevSyncing;
    }
    this.onTick?.(timeMs / 1000);
  }

  destroy() {
    this.destroyed = true;
    this.stopTracking();
    this.player?.removeEventListener?.('statechange', this.onPlayerStateChange);
    if (this.api?.player?.output && 'handler' in this.api.player.output) {
      this.api.player.output.handler = undefined;
    }
    this.api = null;
  }
}
