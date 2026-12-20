// Event-scoped background engine â€” the Zoom model. ONE camera LocalVideoTrack +
// ONE MediaPipe pipeline for the WHOLE event; each room (main / breakout /
// manual) publishes the same already-processed track, so:
//   â€¢ room transitions never rebuild segmentation (the 3.5â€“8.8s cold cost and
//     ~300ms/frame warmup jank measured on prod 2026-06-07 happen ONCE)
//   â€¢ persistence is structural â€” the background IS the track, everywhere,
//     until the user changes it or closes the browser
//   â€¢ every apply after the first is a switchTo() (measured 244â€“409ms)
// Serialization / latest-wins / watchdog semantics live in bgEngineCore (pure,
// unit-tested); this shell binds them to livekit-client + track-processors.
import { createLocalVideoTrack, LocalVideoTrack, TrackEvent, VideoPresets } from 'livekit-client';
import {
  BG_BLUR_RADIUS,
  BG_CAPTURE_RESOLUTION,
  createBackgroundProcessor,
  isBackgroundSupported,
  loadBgProcessors,
  prewarmBackground,
  resolveAssetPaths,
} from './backgroundEffects';
import {
  createApplyQueue,
  pickBgProfile,
  samePref,
  type ApplyQueue,
  type ApplyResult,
  type BgProfile,
} from './bgEngineCore';
import { createFrameHealthMonitor, type FrameStats } from './bgFrameHealth';
import { loadBgPreference, saveBgPreference, type BgPreference } from './bgPreference';
import { BG_NOFLASH_TRANSFORMER } from './featureFlags';
import { useToastStore } from '@/stores/toastStore';
import { CUSTOM_BG_URL, loadCustomBg, saveCustomBg } from './bgUploadStore';

const BG_STALL_MS = 4000;

export interface BgEngineState {
  supported: boolean;
  applying: boolean;
  current: BgPreference;
  degraded: boolean;
  /** The event camera is captured (the browser's camera light is on) and not
   *  muted. 18 Sep 2026 (Shradha): between capture and the room publish the
   *  tile used to read "camera off" while the light was on; the rooms show
   *  "Starting camera" while this is true and nothing is published yet. */
  cameraCaptured: boolean;
}

function bgDebug(...args: unknown[]): void {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('rsn_bg_debug')) {
      // eslint-disable-next-line no-console
      console.log('[bg]', ...args);
    }
  } catch { /* ignore */ }
}

function detectModernApi(): boolean {
  return typeof (window as any).MediaStreamTrackGenerator !== 'undefined'
    && typeof (window as any).MediaStreamTrackProcessor !== 'undefined';
}

function detectProfile(): BgProfile {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)
    || (nav.maxTouchPoints > 1 && /Mac/.test(nav.userAgent)); // iPadOS masquerades as Mac
  return pickBgProfile({
    isMobile,
    cores: nav.hardwareConcurrency ?? 4,
    deviceMemoryGB: nav.deviceMemory ?? 8,
    modernApi: detectModernApi(),
  });
}

class BgEngine {
  private track: LocalVideoTrack | null = null;
  private trackPromise: Promise<LocalVideoTrack | null> | null = null;
  private processor: any = null;
  private queue: ApplyQueue;
  private profile: BgProfile = detectProfile();
  private modernApi: boolean = detectModernApi();
  private reduced = false;
  private listeners = new Set<() => void>();
  private stateCache: BgEngineState;
  private lastFrameAt = 0;
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  private customUrl: string | null = null; // live object URL for the IDB upload
  private destroyed = false;
  // 20 Dec 2026, 1:1 meetings: capture at full quality until a background is used (preferFullCapture).
  private fullCapture = false;
  private capturedFull = false;
  private savedApply: Promise<unknown> = Promise.resolve();
  private lastDegradeToastAt = 0; // Bugâ‘¢ â€” debounce the auto-disable toast

  constructor() {
    this.stateCache = {
      supported: false,
      applying: false,
      current: loadBgPreference() ?? { mode: 'disabled' },
      degraded: false,
      cameraCaptured: false,
    };
    this.queue = createApplyQueue(
      {
        hasPipeline: () => !!this.processor,
        dropPipeline: () => this.disposeProcessor(),
        build: (pref) => this.execBuild(pref),
        switchTo: (pref) => this.execSwitch(pref),
      },
      {
        onStateChange: (s) => {
          this.patch({ applying: s.applying, current: s.currentPref });
        },
        onError: (err) => {
          bgDebug('apply failed', err);
        },
        onHardFail: (err, pref) => {
          // A wedged WASM worker â€” raw camera is the safe state.
          bgDebug('apply hard-fail (watchdog)', pref, err);
          this.patch({ current: { mode: 'disabled' }, degraded: true });
          saveBgPreference({ mode: 'disabled' });
        },
      },
    );
    void this.probeSupport();
  }

  /** Capability probe that can never be defeated by the network. Two failure
   *  shapes both used to hide the BG button for the whole event:
   *    â€¢ a REJECTED module import was cached as "unsupported" forever
   *    â€¢ a STALLED import (no timeout on dynamic import) hung the first and
   *      only probe, so no retry ever ran
   *  Now every attempt is timeout-raced and the loop keeps going for the
   *  event's lifetime (genuine-unsupported devices hit the cached answer, so
   *  later laps cost a microtask). Converges the moment the chunk lands. */
  private async probeSupport(attempt = 0): Promise<void> {
    if (this.destroyed) return;
    const s = await Promise.race([
      isBackgroundSupported(),
      new Promise<null>((r) => setTimeout(() => r(null), 8000)), // stalled fetch â‡’ check again later
    ]);
    bgDebug('probe attempt', attempt, 'â†’', s === null ? 'stalled' : s);
    if (s) {
      this.patch({ supported: true });
      void prewarmBackground(); // HTTP-cache wasm+model early
      return;
    }
    setTimeout(() => { void this.probeSupport(attempt + 1); }, Math.min(15_000, 2000 * (attempt + 1)));
  }

  // â”€â”€ public state for React â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  getState(): BgEngineState { return this.stateCache; }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private patch(p: Partial<BgEngineState>) {
    this.stateCache = { ...this.stateCache, ...p };
    this.listeners.forEach((fn) => fn());
  }

  // â”€â”€ camera track (one per event) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** A 1:1 meeting has one picture to send, so with no background it goes out at the camera's full quality, as it did
   *  before meetings used this engine. Events keep the smaller capture. Called before the first ensureTrack. */
  preferFullCapture(): void { this.fullCapture = true; }

  /** Resolves once the remembered background is on the new camera track, or after `ms`. A 1:1 meeting waits for it
   *  before sending the picture, so someone who chose blur is not first seen without it. */
  async savedBackgroundReady(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.savedApply.catch(() => undefined), // a background that failed leaves the plain camera, as apply() says
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
    clearTimeout(timer);
  }

  private backgroundCapture() {
    return {
      ...BG_CAPTURE_RESOLUTION,
      frameRate: this.profile.maxFps * 2, // capture headroom; segmentation is fps-capped separately
    };
  }

  /** Create (once) and return the event camera track. The saved background is
   *  applied CONCURRENTLY â€” publish immediately; the processed output replaces
   *  the sender's track the moment it attaches.
   *  @param applySaved re-apply the persisted pref after creation (the
   *  publisher path wants this; the queue's own build path must NOT â€” it is
   *  already executing an apply). */
  ensureTrack(applySaved = true): Promise<LocalVideoTrack | null> {
    if (this.destroyed) return Promise.resolve(null);
    // Self-heal: if a teardown race ever stopped the track (readyState 'ended'),
    // re-acquire instead of handing rooms a dead camera for the rest of the event.
    if (this.track && this.track.mediaStreamTrack?.readyState === 'ended' && !this.track.isMuted) {
      bgDebug('engine track ended unexpectedly â€” reacquiring');
      this.disposeProcessor();
      this.queue.notePipelineLost(); // reality = raw camera; saved pref re-applies on recreate
      try { this.track.stop(); } catch { /* already dead */ }
      this.track = null;
      this.trackPromise = null;
    }
    if (!this.trackPromise) {
      this.trackPromise = (async () => {
        try {
          const full = this.fullCapture && applySaved && (loadBgPreference()?.mode ?? 'disabled') === 'disabled';
          const track = await createLocalVideoTrack({
            resolution: full ? VideoPresets.h720.resolution : this.backgroundCapture(),
          });
          // The person left while the camera was still opening: let it go, or its light stays on.
          if (this.destroyed) {
            track.stop();
            return null;
          }
          this.capturedFull = full;
          this.track = track;
          this.watchCapture(track);
          if (applySaved) {
            const pref = loadBgPreference();
            if (pref && pref.mode !== 'disabled' && (await isBackgroundSupported())) {
              this.savedApply = this.apply(pref); // fire-and-forget â€” never blocks publish
            }
          }
          return track;
        } catch (err) {
          bgDebug('camera acquire failed', err);
          this.trackPromise = null; // allow retry (permission re-grant etc.)
          return null;
        }
      })();
    }
    return this.trackPromise;
  }

  getTrack(): LocalVideoTrack | null { return this.track; }

  /** Mirror the track's mute lifecycle into `cameraCaptured` (a muted SDK
   *  camera track has its capture stopped; unmute reacquires it). */
  private watchCapture(track: LocalVideoTrack): void {
    const refresh = () => {
      const captured = this.track === track && !track.isMuted;
      if (captured !== this.stateCache.cameraCaptured) this.patch({ cameraCaptured: captured });
    };
    track.on(TrackEvent.Muted, refresh);
    track.on(TrackEvent.Unmuted, refresh);
    track.on(TrackEvent.Ended, refresh);
    refresh();
  }

  // â”€â”€ applies â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** User picked a preset / blur / off. Persists on success. */
  async apply(pref: BgPreference): Promise<ApplyResult> {
    this.patch({ degraded: false });
    const resolved = await this.resolvePref(pref);
    if (!resolved) return 'failed';
    const res = await this.queue.request(resolved.runtime);
    if (res === 'applied') saveBgPreference(resolved.persisted);
    return res;
  }

  /** User picked a custom image file. Stored in IDB so it survives refresh. */
  async applyUpload(file: Blob): Promise<ApplyResult> {
    try { await saveCustomBg(file); } catch { /* still usable this session */ }
    if (this.customUrl) URL.revokeObjectURL(this.customUrl);
    this.customUrl = URL.createObjectURL(file);
    this.patch({ degraded: false });
    const res = await this.queue.request({ mode: 'image', imageUrl: this.customUrl });
    if (res === 'applied') saveBgPreference({ mode: 'image', imageUrl: CUSTOM_BG_URL });
    return res;
  }

  /** Panel opened â€” build the pipeline while the user is still choosing, so the
   *  first apply is an instant switchTo instead of a multi-second cold build. */
  prewarmPipeline(): void {
    if (!this.stateCache.supported || !this.track) return;
    void this.queue.prewarm();
  }

  /** Map the persisted/UI pref to what the pipeline runs (IDB sentinel â†’ URL). */
  private async resolvePref(
    pref: BgPreference,
  ): Promise<{ runtime: BgPreference; persisted: BgPreference } | null> {
    if (pref.mode === 'image' && pref.imageUrl === CUSTOM_BG_URL) {
      if (!this.customUrl) {
        const blob = await loadCustomBg();
        if (!blob) return null; // upload gone (cleared storage) â€” caller treats as failed
        this.customUrl = URL.createObjectURL(blob);
      }
      return { runtime: { mode: 'image', imageUrl: this.customUrl }, persisted: pref };
    }
    if (pref.mode === 'image' && this.customUrl === pref.imageUrl) {
      return { runtime: pref, persisted: { mode: 'image', imageUrl: CUSTOM_BG_URL } };
    }
    return { runtime: pref, persisted: pref };
  }

  // â”€â”€ executor (queue-serialized; never call directly) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private async execBuild(pref: BgPreference): Promise<void> {
    // A click can land before the camera exists (page still booting, publisher
    // not yet connected). The OLD hook remembered the choice for later; the
    // engine goes further â€” acquire the camera now (deduped with the
    // publisher's ensureTrack via the same promise) and proceed. Without this
    // the user's first click silently failed with bg_no_track.
    // #5 (3 Jul, Stefan iOS) — iOS Safari SUSPENDS and ends the camera
    // MediaStreamTrack while a native file picker (the background upload) is
    // open. this.track is then non-null but 'ended'; the old `?? ensureTrack`
    // short-circuited on the non-null dead track, so the uploaded background
    // built on a corpse and the self-view went blank ("stopped seeing
    // myself"). Route an ended-but-unmuted track through ensureTrack, whose
    // self-heal reacquires the camera. A muted 'ended' track is a normal
    // camera-off state and must NOT be reacquired.
    const trackDead = !!this.track
      && this.track.mediaStreamTrack?.readyState === 'ended'
      && !this.track.isMuted;
    const track = (this.track && !trackDead) ? this.track : await this.ensureTrack(false);
    if (!track) throw new Error('bg_no_track');
    const mod = await loadBgProcessors();
    if (!mod) throw new Error('bg_module_unavailable');
    const assetPaths = await resolveAssetPaths();
    this.reduced = false;
    // Judge frame health against the DEVICE'S OWN target fps, not a fixed 15fps.
    // A mobile profile (maxFps 8–10 ⇒ 100–125ms/frame) was being measured
    // against the 66ms 15fps budget, so ordinary mobile frames read as breaches
    // and the effect self-disabled after a few seconds (Ali, 9 Jun). Budget =
    // 1000/maxFps; watchdog scales with it so one jank spike doesn't kill it.
    const frameBudgetMs = Math.round(1000 / Math.max(1, this.profile.maxFps));
    const monitor = createFrameHealthMonitor({
      onReduce: () => this.stepDownFps(),
      onDisable: () => { void this.autoDisable('degrade'); },
      budgetMs: frameBudgetMs,
      watchdogMs: Math.max(250, frameBudgetMs * 3),
    });
    const onFrameProcessed = (stats: FrameStats) => {
      this.lastFrameAt = Date.now();
      monitor(stats);
    };
    // Flag on â†’ vendored no-flash transformer on EVERY supported path
    // (2026-06-09). It subclasses the library's VideoTransformer, so the
    // ProcessorWrapper drives it identically on the modern (Chrome/Edge) AND
    // the canvas.captureStream fallback (iOS Safari / older Android) paths.
    // The one delta vs stock is dropping the first-frame RAW clone the stock
    // transformer enqueues to mask cold model-load â€” which briefly reveals the
    // user's real room on apply. We prewarm the model, so we process the first
    // frame normally instead. Originally desktop-only out of caution; extended
    // to mobile because that flash is exactly what phone users see, and the
    // mask source is the SAME proven category mask (zero edge-quality change).
    // Module is dynamically imported so the heavy code stays code-split. Flag
    // off reverts to the stock BackgroundProcessor everywhere.
    const useNoFlash = BG_NOFLASH_TRANSFORMER;
    const proc = useNoFlash
      ? await this.buildNoFlashProcessor(mod, pref, assetPaths, onFrameProcessed)
      : pref.mode === 'disabled'
        ? mod.BackgroundProcessor({ mode: 'disabled', maxFps: this.profile.maxFps, assetPaths, onFrameProcessed })
        : createBackgroundProcessor(mod, { pref, maxFps: this.profile.maxFps, assetPaths, onFrameProcessed });
    await this.useBackgroundCapture(track);
    await track.setProcessor(proc);
    this.processor = proc;
    this.startStallWatchdog();
    bgDebug('pipeline built', pref.mode, 'maxFps', this.profile.maxFps,
      useNoFlash ? 'noflash' : 'stock', this.modernApi ? 'modern' : 'fallback');
  }

  /** Segmenting every full-size frame is more than many devices can do, so the first background of a full-quality
   *  meeting moves the same camera to the size and rate the events segment at. */
  private async useBackgroundCapture(track: LocalVideoTrack): Promise<void> {
    if (!this.capturedFull || track.isMuted) return;
    const deviceId = await track.getDeviceId(false);
    await track.restartTrack({ resolution: this.backgroundCapture(), ...(deviceId ? { deviceId: { ideal: deviceId } } : {}) });
    this.capturedFull = false;
  }

  /** Build a BackgroundProcessorWrapper around the vendored confidence-mask
   *  transformer. switchTo/restart/destroy/mode all come from the library's
   *  exported wrapper unchanged â€” only the transformer differs. */
  private async buildNoFlashProcessor(
    mod: any, pref: BgPreference, assetPaths: any, onFrameProcessed: (s: FrameStats) => void,
  ): Promise<any> {
    const { NoFlashBackgroundTransformer } = await import('./bgNoFlashTransformer');
    const tOpts: any = { assetPaths, onFrameProcessed };
    if (pref.mode === 'blur') tOpts.blurRadius = BG_BLUR_RADIUS;
    else if (pref.mode === 'image') tOpts.imagePath = pref.imageUrl;
    else tOpts.backgroundDisabled = true; // passthrough (prewarm)
    return new mod.BackgroundProcessorWrapper(
      new NoFlashBackgroundTransformer(tOpts),
      'background-processor',
      { maxFps: this.profile.maxFps },
    );
  }

  private async execSwitch(pref: BgPreference): Promise<void> {
    const proc = this.processor;
    if (!proc?.switchTo) throw new Error('bg_no_pipeline');
    // blurRadius must ride along â€” the library's switchTo default (10) is
    // visibly weaker than the tuned RSN radius (bg-visual smoke caught this).
    if (pref.mode === 'blur') await proc.switchTo({ mode: 'background-blur', blurRadius: BG_BLUR_RADIUS });
    else if (pref.mode === 'image') await proc.switchTo({ mode: 'virtual-background', imagePath: pref.imageUrl });
    else await proc.switchTo({ mode: 'disabled' }); // warm passthrough â€” re-enable stays instant
  }

  private disposeProcessor(): void {
    const proc = this.processor;
    this.processor = null;
    this.stopStallWatchdog();
    const track = this.track;
    void (async () => {
      try { await track?.stopProcessor?.(); } catch { /* already detached */ }
      try { await proc?.destroy?.(); } catch { /* already gone */ }
    })();
  }

  // â”€â”€ safety nets (one pipeline â†’ one set of nets) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Sustained slow frames: lower the SEGMENTATION rate in place via capture
   *  constraints â€” works on both the modern and fallback paths, no rebuild. */
  private stepDownFps(): void {
    if (this.reduced) return;
    this.reduced = true;
    bgDebug('reduce â†’', this.profile.reducedFps, 'fps');
    void this.track?.mediaStreamTrack
      ?.applyConstraints({ frameRate: this.profile.reducedFps })
      .catch(() => { /* constraint unsupported â€” the disable ladder still guards */ });
  }

  private async autoDisable(reason: string): Promise<void> {
    bgDebug('auto-disable:', reason);
    this.stopStallWatchdog();
    await this.queue.request({ mode: 'disabled' });
    this.disposeProcessor(); // device can't cope â€” free the WASM/GL memory too
    this.patch({ degraded: true, current: { mode: 'disabled' } });
    // Persist Off so room hops / refreshes don't re-spin a pipeline the device
    // already proved it can't sustain. The user can re-enable explicitly.
    saveBgPreference({ mode: 'disabled' });
    // Bugâ‘¢ (2026-06-08) â€” the degraded notice only showed INSIDE the BG panel,
    // so a user who never reopened it didn't know their background vanished.
    // Surface a transient toast (zustand store, read outside React) the moment
    // it self-disables â€” debounced so a flapping device doesn't spam toasts.
    const now = Date.now();
    if (now - this.lastDegradeToastAt > 30_000) {
      this.lastDegradeToastAt = now;
      try {
        useToastStore.getState().addToast(
          "Background turned off â€” your device couldn't keep up. You can choose it again.",
          'info',
        );
      } catch { /* store unavailable â€” panel notice still covers it */ }
    }
  }

  private startStallWatchdog(): void {
    this.stopStallWatchdog();
    this.lastFrameAt = Date.now();
    this.stallTimer = setInterval(() => {
      if (!this.processor) return;
      if (this.track?.isMuted) { this.lastFrameAt = Date.now(); return; } // camera off: silence expected
      if (this.stateCache.current.mode === 'disabled') return;            // passthrough emits no stats
      if (Date.now() - this.lastFrameAt > BG_STALL_MS) void this.autoDisable('stall');
    }, 1000);
  }

  private stopStallWatchdog(): void {
    if (this.stallTimer) { clearInterval(this.stallTimer); this.stallTimer = null; }
  }

  // â”€â”€ teardown (event exit) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.stopStallWatchdog();
    const proc = this.processor;
    this.processor = null;
    try { await this.track?.stopProcessor?.(); } catch { /* noop */ }
    try { await proc?.destroy?.(); } catch { /* noop */ }
    try { this.track?.stop(); } catch { /* noop */ }
    this.track = null;
    this.trackPromise = null;
    this.patch({ cameraCaptured: false });
    if (this.customUrl) { URL.revokeObjectURL(this.customUrl); this.customUrl = null; }
    this.listeners.clear();
  }
}

let _engine: BgEngine | null = null;

/** The per-tab engine. Created lazily on first use (event entry). */
export function getBgEngine(): BgEngine {
  if (!_engine) _engine = new BgEngine();
  return _engine;
}

/** Tear down on event exit â€” the next event gets a fresh engine. */
export async function destroyBgEngine(): Promise<void> {
  const e = _engine;
  _engine = null;
  if (e) await e.destroy();
}

export { samePref };
export type { BgPreference };
