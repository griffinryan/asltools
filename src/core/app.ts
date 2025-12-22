import { BasicRenderer } from '../rendering/renderer';
import { HUD } from '../rendering/hud';
import { ensureCrossOriginIsolation } from '../lib/coop-coep';
import { TasksTracker } from '../tracking/mediapipe-tasks-tracker';
import type { Tracker } from '../tracking/tracker';
import type { ThreeAvatarRenderer, AvatarStatus } from '../rendering/avatar-three';
import { AnimationEngine } from '../animation/engine';
import { AnimationDirector } from '../animation/director';
import type { RecognizerOutboundMessage } from '../recognition/types';
import { RagHelper } from '../recognition/rag';
import { PhraseBuilder } from './phrase-builder';
import { PhraseUI } from './phrase-ui';
import { MotionEstimator } from './motion';
import { RealtimeSession, type RealtimeStatus } from './conversation/realtime-session';
import type { EmotionPayload, ProsodyPayload } from './conversation/realtime-session';
import type { AnimationPlan } from './conversation/types';
import { PcmPlayer } from './audio/pcm-player';

const MODEL_URL = '/models/how2sign.onnx';
const LABELS_URL = '/models/how2sign-labels.txt';
const DEFAULT_LABELS = ['HELLO', 'FRIEND', 'THANK-YOU', 'WHAT', 'PLEASE', 'YES', 'NO'];

type TranscriptUpdate = { text: string; isFinal: boolean; confidence: number };

export class App {
  private videoEl: HTMLVideoElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private renderer: BasicRenderer | null = null;
  private hud: HUD | null = null;
  private tracker: Tracker | null = null;
  private phraseBuilder: PhraseBuilder | null = null;
  private phraseUI: PhraseUI | null = null;
  private recognizer: Worker | null = null;
  private avatarCanvas: HTMLCanvasElement | null = null;
  private avatarRenderer: ThreeAvatarRenderer | null = null;
  private lastLatencyMs: number | null = null;
  private rag: RagHelper | null = null;
  private ragContext: { title: string; body: string } | null = null;
  private lastGlossId: string | null = null;
  private labels: string[] = DEFAULT_LABELS;
  private transcript: TranscriptUpdate | null = null;
  private micStatus: 'off' | 'listening' | 'unavailable' | 'error' = 'unavailable';
  private motion: MotionEstimator | null = null;
  private lastPayloadLog = 0;
  private animator: AnimationEngine | null = null;
  private animationDirector: AnimationDirector | null = null;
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
  private lastSnapshot: ReturnType<PhraseBuilder['snapshot']> | null = null;
  private lastMotion: ReturnType<MotionEstimator['update']> | null = null;
  private llmPending = false;
  private realtime: RealtimeSession | null = null;
  private pcm: PcmPlayer | null = null;
  private realtimeStatus: RealtimeStatus = 'idle';

  private rafId: number | null = null;
  private lastFrame = performance.now();
  private running = false;

  async initialize(): Promise<void> {
    this.videoEl = document.getElementById('webcam') as HTMLVideoElement | null;
    this.canvasEl = document.getElementById('canvas') as HTMLCanvasElement | null;
    this.avatarCanvas = document.getElementById('avatarCanvas') as HTMLCanvasElement | null;

    if (!this.videoEl || !this.canvasEl) {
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
    this.phraseBuilder = new PhraseBuilder();
    this.phraseUI = new PhraseUI();
    this.rag = new RagHelper();
    this.labels = await this.loadLabels();
    this.startRecognizerWorker(this.tracker.getBuffers());
    this.setupRealtime();
    this.motion = new MotionEstimator(this.tracker.getBuffers());
    this.setupAvatar();

    await this.tracker.initialize();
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
      } catch (err) {
        console.error('Microphone permission denied', err);
        this.micStatus = 'error';
      }
    }
    if (this.realtime) {
      if (this.micStatus === 'error') {
        console.warn('Microphone permission denied; realtime audio disabled.');
      } else {
        try {
          await this.realtime.start();
        } catch (err) {
          console.error('Realtime failed to start', err);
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
    this.recognizer?.postMessage({ type: 'stop' });
    this.llmPending = false;
    this.lastConversation = null;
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

    if (this.phraseBuilder && this.phraseUI) {
      const presence = this.tracker.getPresence();
      const affect = this.tracker.getAffect();
      const motion = this.motion ? this.motion.update(timestamp) : null;
      if (this.animationDirector) {
        this.animationDirector.setGazeFromTracking(motion);
      }
      this.phraseBuilder.updateContext(timestamp, {
        handsPresent: presence.handsPresent,
        affect,
        audioBias: this.buildAudioBias()
      });
      const snapshot = this.phraseBuilder.snapshot(timestamp);
      this.lastSnapshot = snapshot;
      if (motion) {
        this.lastMotion = motion;
      }
      this.maybeUpdateContext(snapshot);
      this.phraseUI.render(
        snapshot,
        this.lastLatencyMs ?? undefined,
        this.ragContext ?? undefined,
        {
          transcript: this.transcript,
          micStatus: this.micStatus,
          mode: presence.handsPresent ? 'asl+audio' : 'audio-only',
          motion,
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
      this.maybeLogPayload(timestamp, snapshot, presence, affect ?? undefined, motion ?? undefined);
    }
    this.rafId = requestAnimationFrame(this.frame);
  };

  private maybeUpdateContext(snapshot: ReturnType<PhraseBuilder['snapshot']>): void {
    if (!this.rag) return;
    const top = snapshot.topGlosses[0];
    if (!top) return;
    if (top.id === this.lastGlossId) return;
    this.lastGlossId = top.id;
    void this.rag.lookup(top.id).then((res) => {
      if (!res) {
        this.ragContext = null;
        return;
      }
      const example = res.entry.examples?.[0] ?? '';
      const notes = res.entry.notes ?? '';
      const body = [res.entry.english.join(', '), notes, example].filter(Boolean).join(' • ');
      this.ragContext = { title: res.entry.gloss, body };
    });
  }

  private startRecognizerWorker(buffers: ReturnType<Tracker['getBuffers']>): void {
    const workerUrl = new URL('../recognition/asl-recognizer.worker.ts', import.meta.url);
    this.recognizer = new Worker(workerUrl, { type: 'module' });
    this.recognizer.addEventListener('message', (event: MessageEvent<RecognizerOutboundMessage>) => {
      if (event.data.type === 'hypotheses' && this.phraseBuilder) {
        this.phraseBuilder.ingest(event.data.at, event.data.hypotheses);
        if (event.data.hypotheses[0]) {
          this.lastLatencyMs = event.data.hypotheses[0].latencyMs;
        }
      }
    });
    this.recognizer.postMessage({
      type: 'init',
      buffers,
      config: {
        maxHz: 18,
        minConfidence: 0.45,
        modelUrl: MODEL_URL,
        labels: this.labels
      }
    });
  }

  private async loadLabels(): Promise<string[]> {
    try {
      const res = await fetch(LABELS_URL);
      if (!res.ok) throw new Error(`Failed to load labels: ${res.status}`);
      const text = await res.text();
      const lines = text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.length ? lines : DEFAULT_LABELS;
    } catch (err) {
      console.warn('Falling back to default labels', err);
      return DEFAULT_LABELS;
    }
  }

  private setupRealtime(): void {
    const apiKey = import.meta.env.VITE_OPENAI_API_KEY;
    if (!apiKey) {
      console.warn('VITE_OPENAI_API_KEY not set; realtime disabled.');
      return;
    }
    this.pcm = new PcmPlayer();
    const chatStatusEl = document.getElementById('chatStatus');
    this.realtime = new RealtimeSession({
      apiKey,
      baseUrl: import.meta.env.VITE_OPENAI_REALTIME_URL,
      model: import.meta.env.VITE_OPENAI_REALTIME_MODEL,
      voice: import.meta.env.VITE_OPENAI_REALTIME_VOICE,
      sampleRate: 24000,
      onStatus: (state) => {
        this.realtimeStatus = state;
        if (chatStatusEl) {
          chatStatusEl.textContent = `Realtime: ${state}`;
          chatStatusEl.dataset.state = state;
        }
        if (state === 'connected') {
          this.micStatus = 'listening';
        } else if (state === 'connecting') {
          if (this.micStatus !== 'error') {
            this.micStatus = 'unavailable';
          }
        } else if (state === 'error') {
          this.micStatus = 'error';
        } else {
          this.micStatus = 'off';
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
        }
      },
      onReply: (payload) => {
        const started = performance.now();
        this.llmPending = false;
        this.lastConversation = {
          response: {
            reply: payload.text,
            emotion: payload.emotion,
            prosody: payload.prosody,
            animation: payload.animation
          },
          latencyMs: 0
        };
        this.applyProsody(payload.prosody);
        if (this.animationDirector) {
          this.animationDirector.setAnimationPlan(payload.animation);
        }
        this.lastConversation.latencyMs = performance.now() - started;
      },
      onAudio: (pcm) => {
        this.pcm?.enqueue(pcm, 24000);
      }
    });
  }

  private applyProsody(prosody?: ProsodyPayload): void {
    if (!this.animationDirector || !prosody) return;
    this.animationDirector.setProsody(prosody);
  }

  private setupAvatar(): void {
    if (!this.avatarCanvas) return;
    const statusEl = document.getElementById('avatarStatus');
    import('../rendering/avatar-three')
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
      })
      .catch((err: unknown) => {
        console.error('Failed to load avatar', err);
        this.updateAvatarStatus('error', statusEl);
      });
  }

  private updateAvatarStatus(state: AvatarStatus, el: HTMLElement | null) {
    if (!el) return;
    el.textContent = `Avatar: ${state}`;
    el.dataset.state = state;
  }

  private buildAudioBias() {
    if (!this.transcript || !this.transcript.text) return undefined;
    const keywords = Array.from(
      new Set(
        this.transcript.text
          .split(/\s+/)
          .map((w) => w.replace(/[^a-zA-Z]/g, '').toUpperCase())
          .filter((w) => w.length > 2)
      )
    ).slice(0, 8);
    const confidence = Math.min(1, Math.max(0, this.transcript.confidence || 0.5));
    return { keywords, confidence };
  }

  private maybeLogPayload(
    now: number,
    snapshot: ReturnType<PhraseBuilder['snapshot']>,
    presence: ReturnType<NonNullable<App['tracker']>['getPresence']>,
    affect?: ReturnType<NonNullable<App['tracker']>['getAffect']> | undefined,
    motion?: ReturnType<MotionEstimator['update']> | undefined
  ) {
    if (now - this.lastPayloadLog < 750) return;
    this.lastPayloadLog = now;
    const payload = {
      mode: presence.handsPresent ? 'asl+audio' : 'audio-only',
      affect,
      motion,
      content: {
        finalizedPhrase: snapshot.finalized?.title ?? null,
        phrases: snapshot.phrases.map((p) => ({ id: p.id, state: p.state, confidence: p.confidence })),
        glosses: snapshot.topGlosses.slice(0, 3)
      },
      transcript: this.transcript ?? null,
      safety: snapshot.guardrail,
      llm: {
        pending: this.llmPending,
        response: this.lastConversation?.response ?? null
      }
    };
    console.debug('payload', payload);
  }
}
