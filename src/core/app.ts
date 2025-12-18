import { BasicRenderer } from '../rendering/renderer';
import { HUD } from '../rendering/hud';
import { ensureCrossOriginIsolation } from '../lib/coop-coep';
import { TasksTracker } from '../tracking/mediapipe-tasks-tracker';
import type { Tracker } from '../tracking/tracker';
import type { ThreeAvatarRenderer, AvatarStatus } from '../rendering/avatar-three';
import { AnimationEngine } from '../animation/engine';
import { sampleVocabulary } from '../vocab/sample';
import type { RecognizerOutboundMessage } from '../recognition/types';
import { RagHelper } from '../recognition/rag';
import { PhraseBuilder } from './phrase-builder';
import { PhraseUI } from './phrase-ui';
import { SpeechCapture, type TranscriptUpdate } from './speech';
import { MotionEstimator } from './motion';
import { ConversationLoop } from './conversation/conversation-loop';
import type { ConversationObservation, ConversationResult } from './conversation/types';
import { ElevenLabsTTS } from './conversation/tts';
import { AudioPlayer } from './audio-player';

const MODEL_URL = '/models/how2sign.onnx';
const LABELS_URL = '/models/how2sign-labels.txt';
const DEFAULT_LABELS = ['HELLO', 'FRIEND', 'THANK-YOU', 'WHAT', 'PLEASE', 'YES', 'NO'];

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
  private speech: SpeechCapture | null = null;
  private transcript: TranscriptUpdate | null = null;
  private micStatus: 'off' | 'listening' | 'unavailable' | 'error' = 'unavailable';
  private motion: MotionEstimator | null = null;
  private lastPayloadLog = 0;
  private animator: AnimationEngine | null = null;
  private conversation: ConversationLoop | null = null;
  private lastConversation: ConversationResult | null = null;
  private lastSnapshot: ReturnType<PhraseBuilder['snapshot']> | null = null;
  private lastMotion: ReturnType<MotionEstimator['update']> | null = null;
  private llmPending = false;
  private tts: ElevenLabsTTS | null = null;
  private audio: AudioPlayer | null = null;
  private playingFromCache = false;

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
    this.setupSpeech();
    this.setupConversation();
    this.setupTTS();
    this.motion = new MotionEstimator(this.tracker.getBuffers());
    this.setupAvatar();

    await this.tracker.initialize();
    this.hud.setSharedArrayBufferStatus(
      typeof SharedArrayBuffer !== 'undefined' && crossOriginIsolated
    );

    // Surface initial vocab size to console for now
    console.info('Vocabulary entries loaded:', sampleVocabulary.length);
  }

  async start(): Promise<void> {
    if (!this.renderer || !this.tracker || !this.videoEl) return;
    if (this.running) return;

    await this.tracker.start();
    this.speech?.start();
    this.recognizer?.postMessage({
      type: 'init',
      buffers: this.tracker.getBuffers(),
      config: {
        maxHz: 18,
        minConfidence: 0.45,
        modelUrl: MODEL_URL,
        labels: this.labels
      }
    });
    this.running = true;
    this.lastFrame = performance.now();
    this.hud?.setTrackerState('running');
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.tracker?.stop();
    this.speech?.stop();
    this.audio?.stop();
    this.hud?.setTrackerState('idle');
    this.recognizer?.postMessage({ type: 'stop' });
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
      if (this.animator && motion) {
        this.animator.setInputs({
          headYaw: degToRad(motion.headTurnDeg),
          headPitch: degToRad(motion.headTiltDeg),
          torsoLean: degToRad(motion.torsoLeanDeg) * 0.6,
          motionEnergy: motion.motionEnergy,
          visibilityOk: motion.visibilityOk,
          velocityZ: motion.velocityZ
        });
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
                tempo: this.lastConversation.response.animation?.tempo,
                gestures: this.lastConversation.response.animation?.gestures ?? [],
                safety: this.lastConversation.response.safety,
                voice: this.tts ? { fromCache: this.playingFromCache } : undefined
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

  private setupSpeech(): void {
    this.speech = new SpeechCapture({
      onStatus: (status) => {
        this.micStatus = status;
      },
      onTranscript: (update) => {
        this.transcript = update;
        if (update.isFinal) {
          void this.handleFinalTranscript(update);
        }
      }
    });
  }

  private setupConversation(): void {
    this.conversation = new ConversationLoop({
      endpoint: import.meta.env.VITE_LLM_ENDPOINT,
      apiKey: import.meta.env.VITE_LLM_API_KEY,
      model: import.meta.env.VITE_LLM_MODEL,
      temperature: 0.35
    });
  }

  private setupTTS(): void {
    const voiceId = import.meta.env.VITE_ELEVEN_VOICE_ID;
    if (!voiceId) {
      console.warn('VITE_ELEVEN_VOICE_ID not set; TTS playback disabled.');
      return;
    }
    this.tts = new ElevenLabsTTS({
      apiKey: import.meta.env.VITE_ELEVEN_API_KEY,
      voiceId,
      modelId: import.meta.env.VITE_ELEVEN_MODEL_ID ?? 'eleven_turbo_v2_5',
      stability: 0.6,
      similarityBoost: 0.65,
      style: 0.4,
      optimizeStreamingLatency: 2
    });
    this.audio = new AudioPlayer();
  }

  private async handleFinalTranscript(update: TranscriptUpdate): Promise<void> {
    if (!this.conversation) return;
    const presence = this.tracker?.getPresence();
    const snapshot = this.lastSnapshot;
    const motion = this.lastMotion;
    const affect = snapshot?.affect ?? this.tracker?.getAffect() ?? null;
    const mode: ConversationObservation['mode'] = presence?.handsPresent ? 'asl+audio' : 'audio-only';

    const observation: ConversationObservation = {
      transcript: update.text,
      asrConfidence: update.confidence ?? 0.5,
      isFinal: update.isFinal,
      affect: this.mapAffect(affect),
      motion: motion
        ? {
            headTiltDeg: motion.headTiltDeg,
            headTurnDeg: motion.headTurnDeg,
            torsoLeanDeg: motion.torsoLeanDeg,
            motionEnergy: motion.motionEnergy,
            visibilityOk: motion.visibilityOk
          }
        : null,
      mode,
      guardrailMuted: snapshot?.guardrail.muted,
      guardrailReasons: snapshot?.guardrail.reasons ?? [],
      latencyBudgetMs: 9000,
      contextWindow: this.conversation.getHistory()
    };

    this.llmPending = true;
    try {
      const result = await this.conversation.generate(observation);
      this.lastConversation = result;
      this.applyLLMCues(result);
      await this.speak(result);
    } catch (err) {
      console.error('Conversation loop failed', err);
    } finally {
      this.llmPending = false;
    }
  }

  private mapAffect(
    affect: ReturnType<NonNullable<App['tracker']>['getAffect']> | null
  ): ConversationObservation['affect'] | null {
    if (!affect) return null;
    const bucket = affect.bucket?.toLowerCase?.() ?? 'neutral';
    const valenceMap: Record<string, number> = {
      happy: 0.6,
      excited: 0.7,
      neutral: 0,
      sad: -0.5,
      angry: -0.7,
      calm: 0.1
    };
    const arousalMap: Record<string, number> = {
      happy: 0.6,
      excited: 0.75,
      neutral: 0.25,
      sad: 0.2,
      angry: 0.7,
      calm: 0.2
    };
    return {
      bucket,
      confidence: affect.confidence,
      valence: valenceMap[bucket] ?? 0,
      arousal: arousalMap[bucket] ?? 0.25
    };
  }

  private applyLLMCues(result: ConversationResult): void {
    if (!this.animator) return;
    const tempo = result.response.animation?.tempo;
    if (typeof tempo === 'number') {
      const clamped = Math.max(0, Math.min(1, tempo));
      this.animator.setInputs({ motionEnergy: clamped });
    }
  }

  private async speak(result: ConversationResult): Promise<void> {
    if (!this.tts || !this.audio) return;
    const reply = result.response.reply;
    if (!reply) return;
    const emotion = result.response.emotion;
    const arousal = emotion?.arousal ?? 0.3;
    const valence = emotion?.valence ?? 0;

    const stability = clamp(1 - arousal * 0.6, 0.25, 0.95);
    const style = clamp(arousal * 1.2 + (valence > 0.2 ? 0.05 : 0), 0, 1);
    const similarityBoost = 0.65;
    const latencyPref = this.lastSnapshot?.handPresence.present ? 2 : 3;
    this.tts.configure({
      stability,
      style,
      similarityBoost,
      optimizeStreamingLatency: latencyPref
    });

    const wasListening = this.micStatus === 'listening';
    if (wasListening) {
      this.speech?.stop();
    }

    try {
      const volumeDb = result.response.prosody?.volumeDeltaDb ?? 0;
      if (this.audio.supportsStreaming()) {
        try {
          const synthStream = await this.tts.synthStream({ text: reply });
          this.playingFromCache = false;
          await this.audio.playStream(synthStream.stream, volumeDb);
          return;
        } catch (err) {
          console.warn('Streaming TTS failed; falling back to buffered audio', err);
        }
      }
      const synth = await this.tts.synth({ text: reply });
      this.playingFromCache = synth.fromCache;
      await this.audio.play(synth.audio, volumeDb);
    } catch (err) {
      console.error('TTS failed', err);
    } finally {
      if (wasListening) {
        this.speech?.start();
      }
    }
  }

  private setupAvatar(): void {
    if (!this.avatarCanvas) return;
    const statusEl = document.getElementById('avatarStatus');
    import('../rendering/avatar-three')
      .then(({ ThreeAvatarRenderer: Renderer }) => {
        this.animator = new AnimationEngine();
        this.avatarRenderer = new Renderer(this.avatarCanvas as HTMLCanvasElement, {
          onStatus: (state: AvatarStatus) => this.updateAvatarStatus(state, statusEl),
          onUpdate: (delta, elapsed) => (this.animator ? this.animator.update(delta, elapsed) : false)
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

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
