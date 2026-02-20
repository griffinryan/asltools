import { BasicRenderer } from '../rendering/renderer';
import { HUD } from '../rendering/hud';
import { ensureCrossOriginIsolation } from '../lib/coop-coep';
import { TasksTracker } from '../tracking/mediapipe-tasks-tracker';
import type { Tracker } from '../tracking/tracker';
import type { ThreeAvatarRenderer, AvatarStatus } from '../rendering/avatar-three';
import { AnimationEngine } from '../animation/engine';
import { AnimationDirector } from '../animation/director';
import { StatusUI, type InteractionMode } from './status-ui';
import { MotionEstimator } from './motion';
import { RealtimeSession } from './conversation/realtime-session';
import type { EmotionPayload, ProsodyPayload } from './conversation/realtime-session';
import type { AnimationPlan } from './conversation/types';
import { PcmPlayer } from './audio/pcm-player';
import { ObjectDetectorRunner } from '../vision/object-detector';
import { ObjectOverlay } from '../vision/object-overlay';
import { VisualContextBuilder } from './conversation/visual-context';
import type { LoadingController } from './loading-controller';

type TranscriptUpdate = { text: string; isFinal: boolean; confidence: number };

export class App {
  private displayName: string;
  private loading: LoadingController | null;
  private videoEl: HTMLVideoElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private objectCanvas: HTMLCanvasElement | null = null;
  private renderer: BasicRenderer | null = null;
  private hud: HUD | null = null;
  private tracker: Tracker | null = null;
  private statusUI: StatusUI | null = null;
  private objectDetector: ObjectDetectorRunner | null = null;
  private objectOverlay: ObjectOverlay | null = null;
  private avatarCanvas: HTMLCanvasElement | null = null;
  private avatarRenderer: ThreeAvatarRenderer | null = null;
  private transcript: TranscriptUpdate | null = null;
  private micStatus: 'off' | 'listening' | 'unavailable' | 'error' = 'unavailable';
  private motion: MotionEstimator | null = null;
  private lastPayloadLog = 0;
  private animator: AnimationEngine | null = null;
  private animationDirector: AnimationDirector | null = null;
  private visualContext: VisualContextBuilder | null = null;
  private lastConversation:
    | {
        response: {
          reply: string;
          emotion?: EmotionPayload;
          prosody?: ProsodyPayload;
          animation?: AnimationPlan;
          safety?: { blocked: boolean; reason?: string };
        };
        latencyMs: number;
      }
    | null = null;
  private llmPending = false;
  private llmPendingSince: number | null = null;
  private realtimeError: string | null = null;
  private realtime: RealtimeSession | null = null;
  private pcm: PcmPlayer | null = null;

  private rafId: number | null = null;
  private lastFrame = performance.now();
  private running = false;

  constructor(options: { displayName: string; loading?: LoadingController }) {
    this.displayName = options.displayName;
    this.loading = options.loading ?? null;
  }

  async initialize(): Promise<void> {
    this.videoEl = document.getElementById('webcam') as HTMLVideoElement | null;
    this.canvasEl = document.getElementById('canvas') as HTMLCanvasElement | null;
    this.objectCanvas = document.getElementById('objectOverlay') as HTMLCanvasElement | null;
    this.avatarCanvas = document.getElementById('avatarCanvas') as HTMLCanvasElement | null;

    if (!this.videoEl || !this.canvasEl || !this.objectCanvas) {
      throw new Error('Canvas or video element missing from DOM');
    }

    ensureCrossOriginIsolation();

    this.tracker = new TasksTracker({
      video: this.videoEl,
      onStateChange: (state) => this.hud?.setTrackerState(state)
    });

    this.renderer = new BasicRenderer(this.canvasEl, this.videoEl, this.tracker.getBuffers());
    this.hud = new HUD({
      fpsEl: document.getElementById('fps'),
      frameTimeEl: document.getElementById('frameTime'),
      landmarkEl: document.getElementById('landmarkCount'),
      sabEl: document.getElementById('sab'),
      trackerStateEl: document.getElementById('trackerState')
    });
    this.statusUI = new StatusUI();
    this.statusUI.setUserName(this.displayName);
    this.objectDetector = new ObjectDetectorRunner(this.videoEl, {
      maxHz: 3,
      scoreThreshold: 0.5,
      maxResults: 6,
      filterMinScore: 0.5,
      maxAreaRatio: 0.7,
      excludeCategories: ['person', 'human', 'man', 'woman', 'people']
    });
    this.objectOverlay = new ObjectOverlay(this.objectCanvas, this.videoEl, {
      minScore: 0.5
    });
    this.visualContext = new VisualContextBuilder({ minIntervalMs: 1250, maxObjects: 4 });
    this.setupRealtime();
    this.motion = new MotionEstimator(this.tracker.getBuffers());
    const avatarPromise = this.setupAvatar();

    this.loading?.updatePhase('object', 0.2, 'Booting vision models');
    this.loading?.setDetail('Loading object detector…');
    const objectPromise = this.objectDetector
      .initialize()
      .then(() => {
        this.loading?.completePhase('object', 'Object detector ready');
      })
      .catch((err) => {
        this.loading?.setDetail('Object detector failed.');
        throw err;
      });

    this.loading?.updatePhase('tracker', 0.2, 'Requesting camera');
    this.loading?.setDetail('Requesting camera access…');
    const trackerPromise = this.tracker
      .initialize()
      .then(() => {
        this.loading?.completePhase('tracker', 'Camera ready');
      })
      .catch((err) => {
        this.loading?.setDetail('Camera permission required.');
        throw err;
      });

    await Promise.all([objectPromise, trackerPromise, avatarPromise]);
    this.hud.setSharedArrayBufferStatus(
      typeof SharedArrayBuffer !== 'undefined' && crossOriginIsolated
    );
  }

  async start(): Promise<void> {
    if (!this.renderer || !this.tracker || !this.videoEl) return;
    if (this.running) return;

    const micPromise = this.realtime?.prepareMic();
    await this.tracker.start();
    if (micPromise) {
      try {
        await micPromise;
        this.realtimeError = null;
      } catch (err) {
        console.error('Microphone permission denied', err);
        this.micStatus = 'error';
        this.realtimeError = 'Microphone permission denied';
      }
    }
    if (this.realtime) {
      if (this.micStatus === 'error') {
        console.warn('Microphone permission denied; realtime audio disabled.');
      } else {
        try {
          await this.realtime.start();
          this.realtimeError = null;
        } catch (err) {
          console.error('Realtime failed to start', err);
          this.micStatus = 'off';
          this.realtimeError = 'Realtime connection failed';
          this.llmPending = false;
          this.llmPendingSince = null;
        }
      }
    } else {
      console.warn('Realtime not configured; skipping audio conversation.');
    }
    this.running = true;
    this.lastFrame = performance.now();
    this.hud?.setTrackerState('running');
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.tracker?.stop();
    void this.realtime?.stop();
    this.pcm?.stop();
    this.hud?.setTrackerState('idle');
    this.llmPending = false;
    this.llmPendingSince = null;
    this.realtimeError = null;
    this.lastConversation = null;
    this.objectDetector?.clear();
    this.objectOverlay?.clear();
  }

  private frame = (timestamp: number) => {
    if (!this.running || !this.renderer || !this.hud || !this.tracker) return;

    const delta = timestamp - this.lastFrame;
    this.lastFrame = timestamp;

    const metrics = this.tracker.getMetrics();
    const fps = delta > 0 ? 1000 / delta : 0;
    this.hud.update({
      fps: metrics.fps || fps,
      frameTime: delta,
      landmarks: metrics.landmarks,
      maxLandmarks: metrics.maxLandmarks
    });

    const drawStats = this.renderer.draw();
    if (drawStats.points === 0 && metrics.landmarks === 0) {
      this.hud.setTrackerState('warming up');
    }
    if (this.objectDetector) {
      this.objectDetector.update(timestamp);
      this.objectOverlay?.render(this.objectDetector.getLastFilteredResult());
    }

    if (this.statusUI) {
      const presence = this.tracker.getPresence();
      const affect = this.tracker.getAffect();
      const motion = this.motion ? this.motion.update(timestamp) : null;
      if (this.animationDirector) {
        this.animationDirector.setGazeFromTracking(motion);
      }
      this.statusUI.render(
        { presence, affect, motion },
        {
          transcript: this.transcript,
          micStatus: this.micStatus,
          realtimeError: this.realtimeError,
          mode: this.getInteractionMode(),
          llm: this.lastConversation
            ? {
                pending: this.llmPending,
                latencyMs: this.lastConversation.latencyMs,
                reply: this.lastConversation.response.reply,
                emotion: this.lastConversation.response.emotion?.primary,
                valence: this.lastConversation.response.emotion?.valence,
                arousal: this.lastConversation.response.emotion?.arousal,
                speakingRate: this.lastConversation.response.prosody?.speakingRate,
                safety: this.lastConversation.response.safety
              }
            : { pending: this.llmPending }
        }
      );
      this.maybeLogPayload(timestamp, presence, affect ?? undefined, motion ?? undefined);
    }
    this.rafId = requestAnimationFrame(this.frame);
  };

  private setupRealtime(): void {
    const apiKey = import.meta.env.VITE_OPENAI_API_KEY;
    if (!apiKey) {
      console.warn('VITE_OPENAI_API_KEY not set; realtime disabled.');
      return;
    }
    this.pcm = new PcmPlayer();
    const chatStatusEl = document.getElementById('chatStatus');
    const instructions = [
      `You are speaking with ${this.displayName}.`,
      'Use their name naturally when it fits.',
      'You may receive visual context tags like [[VIS ...]]. Use them to ground replies and avatar behavior. Do not respond directly to them.'
    ].join(' ');

    this.realtime = new RealtimeSession({
      apiKey,
      baseUrl: import.meta.env.VITE_OPENAI_REALTIME_URL,
      model: import.meta.env.VITE_OPENAI_REALTIME_MODEL,
      voice: import.meta.env.VITE_OPENAI_REALTIME_VOICE,
      sampleRate: 24000,
      instructions,
      onStatus: (state) => {
        if (chatStatusEl) {
          chatStatusEl.textContent = `Realtime: ${state}`;
          chatStatusEl.dataset.state = state;
        }
        if (state === 'connected') {
          this.micStatus = 'listening';
          this.realtimeError = null;
        } else if (state === 'connecting') {
          if (this.micStatus !== 'error') {
            this.micStatus = 'unavailable';
          }
          this.realtimeError = null;
        } else if (state === 'error') {
          if (this.micStatus !== 'error') {
            this.micStatus = 'off';
          }
          this.llmPending = false;
          this.llmPendingSince = null;
          this.realtimeError = this.realtimeError ?? 'Realtime session error';
        } else {
          this.micStatus = 'off';
          this.realtimeError = null;
        }
      },
      onTranscript: (update) => {
        this.transcript = {
          text: update.text,
          confidence: update.confidence ?? 0.5,
          isFinal: update.isFinal
        };
        if (update.isFinal) {
          this.llmPending = true;
          this.llmPendingSince = performance.now();
        }
      },
      onReply: (payload) => {
        const now = performance.now();
        const latencyMs =
          this.llmPendingSince !== null ? Math.max(0, now - this.llmPendingSince) : 0;
        this.llmPending = false;
        this.llmPendingSince = null;
        this.lastConversation = {
          response: {
            reply: payload.text,
            emotion: payload.emotion,
            prosody: payload.prosody,
            animation: payload.animation
          },
          latencyMs
        };
        this.applyProsody(payload.prosody);
        if (this.animationDirector) {
          this.animationDirector.setAnimationPlan(payload.animation);
        }
      },
      onAudio: (pcm) => {
        this.pcm?.enqueue(pcm, 24000);
      },
      onError: (err) => {
        const payload = err as { code?: string; message?: string } | undefined;
        const code = payload?.code ?? 'realtime_error';
        const message = payload?.message ?? 'Realtime error';
        this.realtimeError = `${code}: ${message}`;
      }
    });
  }

  private applyProsody(prosody?: ProsodyPayload): void {
    if (!this.animationDirector || !prosody) return;
    this.animationDirector.setProsody(prosody);
  }

  private setupAvatar(): Promise<void> {
    if (!this.avatarCanvas) return Promise.resolve();
    const statusEl = document.getElementById('avatarStatus');
    this.loading?.updatePhase('avatar', 0.15, 'Loading avatar');
    this.loading?.setDetail('Preparing avatar renderer…');
    return import('../rendering/avatar-three')
      .then(({ ThreeAvatarRenderer: Renderer }) => {
        this.animator = new AnimationEngine();
        this.animationDirector = new AnimationDirector();
        this.avatarRenderer = new Renderer(this.avatarCanvas as HTMLCanvasElement, {
          onStatus: (state: AvatarStatus) => this.updateAvatarStatus(state, statusEl),
          onUpdate: (delta, elapsed) => {
            if (this.animator && this.animationDirector) {
              const inputs = this.animationDirector.update(delta, elapsed);
              if (this.animator.usesClipBase()) {
                this.animator.syncBasePose();
              }
              this.animator.setInputs(inputs);
              return this.animator.update(delta, elapsed);
            }
            return this.animator ? this.animator.update(delta, elapsed) : false;
          }
        });
        this.loading?.updatePhase('avatar', 0.45, 'Streaming avatar');
        this.loading?.setDetail('Streaming avatar model…');
        return this.avatarRenderer.load(
          '/avatars/anime_girl.glb',
          (state: AvatarStatus) => this.updateAvatarStatus(state, statusEl)
        );
      })
      .then(() => {
        if (this.animator && this.avatarRenderer) {
          const bones = this.avatarRenderer.getSkeletonBones();
          if (bones.length) {
            this.animator.bindRigFromBones(bones);
          } else {
            const root = this.avatarRenderer.getModelRoot();
            if (root) this.animator.bindRig(root);
          }
          const root = this.avatarRenderer.getModelRoot();
          if (root) this.animator.bindMorphTargets(root);
          const clipNames = this.avatarRenderer.getClipNames();
          if (clipNames.length) {
            const idle =
              clipNames.find((name) => name.toLowerCase().includes('idle')) ??
              clipNames[0];
            this.avatarRenderer.playClip(idle);
            this.animator.enableClipBase(true);
          }
        }
        this.loading?.completePhase('avatar', 'Avatar ready');
        this.loading?.setDetail('Finalizing interface…');
      })
      .catch((err: unknown) => {
        console.error('Failed to load avatar', err);
        this.updateAvatarStatus('error', statusEl);
        this.loading?.setDetail('Avatar failed to load.');
        throw err;
      });
  }

  private updateAvatarStatus(state: AvatarStatus, el: HTMLElement | null) {
    if (!el) return;
    el.textContent = `Avatar: ${state}`;
    el.dataset.state = state;
  }

  private getInteractionMode(): InteractionMode {
    if (this.micStatus === 'listening') return 'audio+vision';
    if (this.micStatus === 'off' || this.micStatus === 'error') return 'vision-only';
    return 'vision-only';
  }

  private maybeLogPayload(
    now: number,
    presence: ReturnType<NonNullable<App['tracker']>['getPresence']>,
    affect?: ReturnType<NonNullable<App['tracker']>['getAffect']> | undefined,
    motion?: ReturnType<MotionEstimator['update']> | undefined
  ) {
    if (now - this.lastPayloadLog < 750) return;
    this.lastPayloadLog = now;
    const payload = {
      mode: this.getInteractionMode(),
      presence,
      affect,
      motion,
      objects: this.objectDetector?.getLastFilteredResult() ?? null,
      transcript: this.transcript ?? null,
      llm: {
        pending: this.llmPending,
        response: this.lastConversation?.response ?? null
      }
    };
    console.debug('payload', payload);

    if (this.visualContext && this.videoEl) {
      const summary = this.visualContext.update({
        now,
        presence,
        affect: affect ?? null,
        motion: motion ?? null,
        objects: this.objectDetector?.getLastFilteredResult() ?? null,
        frame: { width: this.videoEl.videoWidth, height: this.videoEl.videoHeight }
      });
      if (summary) {
        this.realtime?.sendSystemText(summary, { requestResponse: false });
      }
    }
  }
}
