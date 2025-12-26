import type { AffectState, PresenceSnapshot } from '../tracking/tracker';
import type { MotionSnapshot } from './motion';

function clamp(v: number, min = 0, max = 1) {
  return Math.min(max, Math.max(min, v));
}

export type InteractionMode = 'audio+vision' | 'vision-only' | 'audio-only';

export interface UIExtras {
  transcript?: { text: string; isFinal: boolean; confidence: number } | null;
  micStatus?: 'off' | 'listening' | 'unavailable' | 'error';
  mode?: InteractionMode;
  memory?: {
    hits: string[];
    status?: 'connected' | 'offline';
    state?: 'idle' | 'saving' | 'saved' | 'error';
    summary?: string;
    updatedAt?: string;
  } | null;
  llm?: {
    pending?: boolean;
    reply?: string;
    emotion?: string;
    valence?: number;
    arousal?: number;
    speakingRate?: number;
    tempo?: number;
    gestures?: Array<{ type: string; hand?: string; intensity?: number; durationMs?: number }>;
    safety?: { blocked: boolean; reason?: string; fallbackText?: string };
    latencyMs?: number;
    voice?: { fromCache?: boolean };
  };
}

export interface StatusSnapshot {
  presence: PresenceSnapshot;
  affect?: AffectState | null;
  motion?: MotionSnapshot | null;
}

export class StatusUI {
  private presenceHandsEl: HTMLElement | null;
  private presenceFaceEl: HTMLElement | null;
  private presencePoseEl: HTMLElement | null;
  private affectEl: HTMLElement | null;
  private micEl: HTMLElement | null;
  private modeEl: HTMLElement | null;
  private transcriptEl: HTMLElement | null;
  private motionEl: HTMLElement | null;
  private llmReplyEl: HTMLElement | null;
  private llmMetaEl: HTMLElement | null;
  private llmCuesEl: HTMLElement | null;
  private chatUserEl: HTMLElement | null;
  private chatBotEl: HTMLElement | null;
  private chatMetaEl: HTMLElement | null;
  private chatUserLabelEl: HTMLElement | null;
  private chatBotLabelEl: HTMLElement | null;
  private memoryStatusEl: HTMLElement | null;
  private memoryStateEl: HTMLElement | null;
  private memoryUpdatedEl: HTMLElement | null;
  private memorySummaryEl: HTMLElement | null;
  private memoryRecallEl: HTMLElement | null;

  constructor() {
    this.presenceHandsEl = document.getElementById('presenceHands');
    this.presenceFaceEl = document.getElementById('presenceFace');
    this.presencePoseEl = document.getElementById('presencePose');
    this.affectEl = document.getElementById('affectBadge');
    this.micEl = document.getElementById('micBadge');
    this.modeEl = document.getElementById('modeBadge');
    this.transcriptEl = document.getElementById('transcriptPreview');
    this.motionEl = document.getElementById('motionPanel');
    this.llmReplyEl = document.getElementById('llmReply');
    this.llmMetaEl = document.getElementById('llmMeta');
    this.llmCuesEl = document.getElementById('llmCues');
    this.chatUserEl = document.getElementById('chatUser');
    this.chatBotEl = document.getElementById('chatBot');
    this.chatMetaEl = document.getElementById('chatMeta');
    this.chatUserLabelEl = document.getElementById('chatUserLabel');
    this.chatBotLabelEl = document.getElementById('chatBotLabel');
    this.memoryStatusEl = document.getElementById('memoryStatus');
    this.memoryStateEl = document.getElementById('memoryState');
    this.memoryUpdatedEl = document.getElementById('memoryUpdated');
    this.memorySummaryEl = document.getElementById('memorySummary');
    this.memoryRecallEl = document.getElementById('memoryRecall');
  }

  setUserName(name: string, botName = 'Avatar'): void {
    if (this.chatUserLabelEl) this.chatUserLabelEl.textContent = name;
    if (this.chatBotLabelEl) this.chatBotLabelEl.textContent = botName;
  }

  render(snapshot: StatusSnapshot, extras?: UIExtras) {
    this.renderPresence(snapshot.presence);
    this.renderAffect(snapshot.affect ?? null);
    this.renderMic(extras);
    this.renderTranscript(extras);
    this.renderMotion(snapshot.motion ?? null);
    this.renderLLM(extras);
    this.renderChat(extras);
    this.renderMemory(extras);
  }

  private renderPresence(presence: PresenceSnapshot): void {
    if (this.presenceHandsEl) {
      this.presenceHandsEl.textContent = presence.handsPresent ? 'Hands: present' : 'Hands: absent';
    }
    if (this.presenceFaceEl) {
      this.presenceFaceEl.textContent = presence.facePresent ? 'Face: present' : 'Face: absent';
    }
    if (this.presencePoseEl) {
      this.presencePoseEl.textContent = presence.posePresent ? 'Pose: present' : 'Pose: absent';
    }
  }

  private renderAffect(affect: AffectState | null): void {
    if (!this.affectEl) return;
    if (!affect) {
      this.affectEl.textContent = 'Affect: n/a';
      return;
    }
    this.affectEl.textContent = `Affect: ${affect.bucket} (${Math.round(
      affect.confidence * 100
    )}%)`;
  }

  private renderMic(extras?: UIExtras): void {
    if (!this.micEl || !this.modeEl) return;
    const mic = extras?.micStatus ?? 'unavailable';
    const mode = extras?.mode ?? 'vision-only';
    this.micEl.textContent = `Mic: ${mic}`;
    this.modeEl.textContent = `Mode: ${mode}`;
  }

  private renderTranscript(extras?: UIExtras): void {
    if (!this.transcriptEl) return;
    const t = extras?.transcript;
    if (extras?.micStatus === 'error') {
      this.transcriptEl.textContent = 'Microphone permission required.';
      return;
    }
    if (!t || !t.text) {
      this.transcriptEl.textContent = 'No transcript yet.';
      return;
    }
    this.transcriptEl.textContent = `${t.text} (${Math.round((t.confidence ?? 0.5) * 100)}%)${
      t.isFinal ? ' ✔' : ' …'
    }`;
  }

  private renderMotion(motion: MotionSnapshot | null): void {
    if (!this.motionEl) return;
    if (!motion) {
      this.motionEl.textContent = 'No pose data yet.';
      return;
    }
    const vis = motion.visibilityOk ? 'visible' : 'low-visibility';
    this.motionEl.innerHTML = `
      <div>Head turn: ${motion.headTurnDeg.toFixed(1)}°</div>
      <div>Head tilt: ${motion.headTiltDeg.toFixed(1)}°</div>
      <div>Torso lean: ${motion.torsoLeanDeg.toFixed(1)}°</div>
      <div>Motion energy: ${Math.round(motion.motionEnergy * 100)}%</div>
      <div>Visibility: ${vis}</div>
    `;
  }

  private renderLLM(extras?: UIExtras): void {
    if (!this.llmReplyEl || !this.llmMetaEl || !this.llmCuesEl) return;
    const llm = extras?.llm;
    if (!llm) {
      this.llmReplyEl.textContent = 'LLM not configured.';
      this.llmMetaEl.textContent = '';
      this.llmCuesEl.textContent = 'No cues yet.';
      return;
    }
    const baseReply = llm.reply || 'No reply yet.';
    this.llmReplyEl.textContent = llm.pending ? `${baseReply} (pending…)` : baseReply;

    const emotion =
      llm.emotion === undefined
        ? 'Emotion: n/a'
        : `Emotion: ${llm.emotion}${llm.valence !== undefined ? ` v${llm.valence.toFixed(2)}` : ''}${
            llm.arousal !== undefined ? ` a${llm.arousal.toFixed(2)}` : ''
          }`;
    const prosody =
      llm.speakingRate === undefined
        ? 'Rate: n/a'
        : `Rate: ${llm.speakingRate.toFixed(2)}x`;
    const tempo =
      llm.tempo === undefined ? 'Tempo: n/a' : `Tempo: ${(llm.tempo * 100).toFixed(0)}%`;
    const safety = llm.safety?.blocked
      ? `Safety: blocked (${llm.safety.reason ?? 'unspecified'})`
      : 'Safety: clear';
    const cache = llm.voice?.fromCache ? 'Cache: yes' : 'Cache: no';
    this.llmMetaEl.textContent = [emotion, prosody, tempo, safety, cache].join(' • ');

    if (!llm.gestures || llm.gestures.length === 0) {
      this.llmCuesEl.textContent = 'No gesture cues yet.';
    } else {
      const list = llm.gestures
        .slice(0, 6)
        .map((g) => {
          const parts = [g.type];
          if (g.hand) parts.push(g.hand);
          if (typeof g.intensity === 'number') parts.push(`i${Math.round(clamp(g.intensity) * 100)}%`);
          if (typeof g.durationMs === 'number') parts.push(`${Math.round(g.durationMs)}ms`);
          return parts.join(' • ');
        })
        .join(' | ');
      this.llmCuesEl.textContent = list;
    }
  }

  private renderChat(extras?: UIExtras): void {
    if (!this.chatUserEl || !this.chatBotEl || !this.chatMetaEl) return;
    const t = extras?.transcript;
    if (extras?.micStatus === 'error') {
      this.chatUserEl.textContent = 'Microphone permission required.';
    } else {
      const userText = t?.text ? t.text : 'Waiting for speech…';
      this.chatUserEl.textContent = t?.isFinal ? userText : `${userText} …`;
    }

    const llm = extras?.llm;
    if (!llm) {
      this.chatBotEl.textContent = 'LLM not configured.';
      this.chatMetaEl.textContent = 'LLM: unavailable';
      return;
    }
    const safetyBlocked = llm.safety?.blocked;
    if (safetyBlocked) {
      this.chatBotEl.textContent = llm.safety?.fallbackText ?? 'Muted for safety.';
    } else {
      this.chatBotEl.textContent = llm.reply ? llm.reply : llm.pending ? 'Generating…' : 'No reply yet.';
    }
    const parts: string[] = [];
    parts.push(llm.pending ? 'LLM: pending' : llm.reply ? 'LLM: ready' : 'LLM: idle');
    if (llm.latencyMs !== undefined) {
      parts.push(`Latency: ${llm.latencyMs.toFixed(0)} ms`);
    }
    if (llm.voice?.fromCache !== undefined) {
      parts.push(`Cache: ${llm.voice.fromCache ? 'yes' : 'no'}`);
    }
    parts.push(llm.safety?.blocked ? 'Safety: blocked' : 'Safety: clear');
    this.chatMetaEl.textContent = parts.join(' • ');

  }

  private renderMemory(extras?: UIExtras): void {
    const memory = extras?.memory;
    if (this.memoryStatusEl) {
      const status = memory?.status ?? 'offline';
      this.memoryStatusEl.textContent = status === 'connected' ? 'DB: connected' : 'DB: offline';
    }
    if (this.memoryStateEl) {
      const state = memory?.state ?? 'idle';
      this.memoryStateEl.textContent = `State: ${state}`;
    }
    if (this.memoryUpdatedEl) {
      this.memoryUpdatedEl.textContent = `Last update: ${memory?.updatedAt ?? 'n/a'}`;
    }
    if (this.memorySummaryEl) {
      this.memorySummaryEl.textContent = memory?.summary ?? 'No memory saved yet.';
    }
    if (this.memoryRecallEl) {
      const hits = memory?.hits ?? [];
      if (!hits.length) {
        this.memoryRecallEl.textContent = 'Recall: none';
      } else {
        const summary = hits.map((hit) => truncateText(hit, 120)).join(' • ');
        this.memoryRecallEl.textContent = `Recall: ${summary}`;
      }
    }
  }
}

function truncateText(text: string, maxLength: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(0, maxLength - 1))}…`;
}
