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
import { RealtimeSession, type RealtimeStatus } from './conversation/realtime-session';
import type { EmotionPayload, ProsodyPayload } from './conversation/realtime-session';
import type { AnimationPlan } from './conversation/types';
import { PcmPlayer } from './audio/pcm-player';
import { ObjectDetectorRunner } from '../vision/object-detector';
import { ObjectOverlay } from '../vision/object-overlay';
import { VisualContextBuilder } from './conversation/visual-context';
import { MessageStore } from './conversation/message-store';
import type { AuthState } from './auth';
import type { LoadingController } from './loading-controller';

type TranscriptUpdate = { text: string; isFinal: boolean; confidence: number };

export class App {
  private displayName: string;
  private auth: AuthState;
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
  private realtime: RealtimeSession | null = null;
  private pcm: PcmPlayer | null = null;
  private realtimeStatus: RealtimeStatus = 'idle';
  private messageStore: MessageStore | null = null;
  private messageBuffer: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  private saveStatusEl: HTMLElement | null = null;
  private saveStatusTimeout: number | null = null;
  private memoryHits: string[] = [];
  private memoryStatus: 'connected' | 'offline' = 'offline';
  private memoryState: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
  private memorySummary: string | null = null;
  private memoryUpdatedAt: string | null = null;

  private rafId: number | null = null;
  private lastFrame = performance.now();
  private running = false;

  constructor(options: { displayName: string; auth: AuthState; loading?: LoadingController }) {
    this.displayName = options.displayName;
    this.auth = options.auth;
    this.loading = options.loading ?? null;
  }

  async initialize(): Promise<void> {
    this.videoEl = document.getElementById('webcam') as HTMLVideoElement | null;
    this.canvasEl = document.getElementById('canvas') as HTMLCanvasElement | null;
    this.objectCanvas = document.getElementById('objectOverlay') as HTMLCanvasElement | null;
    this.avatarCanvas = document.getElementById('avatarCanvas') as HTMLCanvasElement | null;
    this.saveStatusEl = document.getElementById('saveStatus');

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
    try {
      this.loading?.updatePhase('memory', 0.15, 'Syncing memory');
      this.loading?.setDetail('Connecting memory store…');
      this.messageStore = await MessageStore.create(this.auth);
      this.memoryStatus = this.messageStore ? 'connected' : 'offline';
    } catch (err) {
      console.warn('Message persistence unavailable', err);
      this.messageStore = null;
      this.memoryStatus = 'offline';
    }
    await this.loadRecentMemories();
    this.loading?.completePhase('memory', 'Memory ready');
    this.setSaveStatus('idle');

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
    this.llmPending = false;
    this.lastConversation = null;
    this.objectDetector?.clear();
    this.objectOverlay?.clear();
    void this.persistConversationMemory();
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
          mode: this.getInteractionMode(),
          memory: {
            hits: this.memoryHits,
            status: this.memoryStatus,
            state: this.memoryState,
            summary: this.memorySummary ?? undefined,
            updatedAt: this.memoryUpdatedAt ?? undefined
          },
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
          if (update.text) {
            void this.messageStore?.persist('user', update.text, {
              confidence: update.confidence ?? 0.5
            });
            this.messageBuffer.push({ role: 'user', content: update.text });
            void this.injectMemoryContext(update.text);
          }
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
        if (payload.text) {
          void this.messageStore?.persist('assistant', payload.text);
          this.messageBuffer.push({ role: 'assistant', content: payload.text });
        }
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
        this.realtime?.sendInputText(summary);
      }
    }
  }

  private setSaveStatus(state: 'idle' | 'saving' | 'saved' | 'error', label?: string): void {
    if (!this.saveStatusEl) return;
    if (this.saveStatusTimeout) {
      window.clearTimeout(this.saveStatusTimeout);
      this.saveStatusTimeout = null;
    }
    this.saveStatusEl.dataset.state = state;
    this.memoryState = state;
    if (state === 'idle') {
      this.saveStatusEl.classList.add('is-hidden');
    } else {
      this.saveStatusEl.classList.remove('is-hidden');
    }
    if (label) {
      this.saveStatusEl.textContent = label;
      return;
    }
    if (state === 'saving') this.saveStatusEl.textContent = 'Saving';
    else if (state === 'saved') this.saveStatusEl.textContent = 'Saved';
    else if (state === 'error') this.saveStatusEl.textContent = 'Save failed';
    else this.saveStatusEl.textContent = '';

    if (state === 'saved' || state === 'error') {
      this.saveStatusTimeout = window.setTimeout(() => {
        this.setSaveStatus('idle');
      }, 2200);
    }
  }

  private buildMemoryChunks(): Array<{ text: string; tags: string[] }> {
    const recent = this.messageBuffer.slice(-8);
    if (recent.length === 0) return [];
    const combined = recent
      .map((entry) => `${entry.role === 'user' ? this.displayName : 'assistant'}: ${entry.content}`)
      .join(' | ');
    const chunks: Array<{ text: string; tags: string[] }> = [];
    const maxChars = 520;
    for (let i = 0; i < combined.length; i += maxChars) {
      const text = combined.slice(i, i + maxChars);
      if (!text.trim()) continue;
      chunks.push({ text, tags: [] });
    }
    const tagSource = recent.map((entry) => entry.content).join(' ');
    const tags = extractTags(tagSource);
    return chunks.map((chunk) => ({ text: chunk.text, tags }));
  }

  private async persistConversationMemory(): Promise<void> {
    if (!this.messageStore) return;
    const chunks = this.buildMemoryChunks();
    if (!chunks.length) return;
    this.setSaveStatus('saving');
    try {
      await this.messageStore.ingestMemories(chunks);
      this.memorySummary = buildSummaryFromChunks(chunks);
      this.memoryUpdatedAt = new Date().toLocaleTimeString();
      this.setSaveStatus('saved');
      this.messageBuffer = [];
    } catch (err) {
      console.warn('Failed to save memory chunks', err);
      this.setSaveStatus('error');
    }
  }

  private async injectMemoryContext(query: string): Promise<void> {
    if (!this.messageStore || !this.realtime) return;
    try {
      const memories = await this.messageStore.searchMemories(query, 4);
      this.memoryHits = memories.map((memory) => memory.text);
      if (this.memoryHits.length) {
        const context = this.memoryHits.join(' | ');
        this.realtime.sendSystemText(`Memory context: ${context}`);
      }
    } catch (err) {
      console.warn('Memory search failed', err);
      this.memoryHits = [];
    }
  }

  private async loadRecentMemories(): Promise<void> {
    if (!this.messageStore) return;
    try {
      const memories = await this.messageStore.fetchRecentMemories(3);
      this.memoryHits = memories.map((memory) => memory.text);
      if (memories[0]) {
        this.memorySummary = truncateText(memories[0].text, 240);
        this.memoryUpdatedAt = new Date(memories[0].created_at).toLocaleTimeString();
      }
    } catch (err) {
      console.warn('Failed to load recent memories', err);
      this.memoryHits = [];
    }
  }
}

const STOPWORDS = new Set([
  'the',
  'and',
  'this',
  'that',
  'with',
  'from',
  'have',
  'your',
  'what',
  'when',
  'where',
  'will',
  'just',
  'like',
  'about',
  'into',
  'they',
  'them',
  'then',
  'there',
  'were',
  'been',
  'are',
  'but',
  'for',
  'you',
  'was',
  'not'
]);

function extractTags(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\\s]/g, ' ')
    .split(/\\s+/)
    .filter((token) => token.length >= 4 && !STOPWORDS.has(token));
  const scores = new Map<string, number>();
  for (const token of tokens) {
    scores.set(token, (scores.get(token) ?? 0) + 1);
  }
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([token]) => token);
}

function buildSummaryFromChunks(chunks: Array<{ text: string }>): string {
  const combined = chunks.map((chunk) => chunk.text).join(' ');
  return truncateText(combined, 240);
}

function truncateText(text: string, maxLength: number): string {
  const clean = text.replace(/\\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(0, maxLength - 1))}…`;
}
