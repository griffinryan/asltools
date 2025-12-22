import type { PhraseSnapshot, PhraseState } from './phrase-builder';

function clamp(v: number, min = 0, max = 1) {
  return Math.min(max, Math.max(min, v));
}

export interface UIExtras {
  transcript?: { text: string; isFinal: boolean; confidence: number } | null;
  micStatus?: 'off' | 'listening' | 'unavailable' | 'error';
  mode?: 'asl+audio' | 'audio-only';
  motion?: {
    headTiltDeg: number;
    headTurnDeg: number;
    torsoLeanDeg: number;
    motionEnergy: number;
    visibilityOk: boolean;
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

export class PhraseUI {
  private glossList: HTMLElement | null;
  private phraseList: HTMLElement | null;
  private latencyEl: HTMLElement | null;
  private contextEl: HTMLElement | null;
  private affectEl: HTMLElement | null;
  private handEl: HTMLElement | null;
  private guardrailBadge: HTMLElement | null;
  private guardrailLog: HTMLElement | null;
  private finalizedEl: HTMLElement | null;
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

  constructor() {
    this.glossList = document.getElementById('glossList');
    this.phraseList = document.getElementById('phraseList');
    this.latencyEl = document.getElementById('recognizerLatency');
    this.contextEl = document.getElementById('ragContext');
    this.affectEl = document.getElementById('affectBadge');
    this.handEl = document.getElementById('handPresence');
    this.guardrailBadge = document.getElementById('guardrailBadge');
    this.guardrailLog = document.getElementById('guardrailLog');
    this.finalizedEl = document.getElementById('finalizedPhrase');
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
  }

  render(
    snapshot: PhraseSnapshot,
    latencyMs?: number,
    context?: { title: string; body: string },
    extras?: UIExtras
  ) {
    this.renderTopGlosses(snapshot);
    this.renderPhrases(snapshot);
    this.renderAffect(snapshot);
    this.renderFinalized(snapshot);
    this.renderGuardrail(snapshot);
    this.renderMic(extras);
    this.renderTranscript(extras);
    this.renderMotion(extras);
    this.renderLLM(extras);
    this.renderChat(extras);
    if (this.latencyEl && typeof latencyMs === 'number') {
      this.latencyEl.textContent = `${latencyMs.toFixed(1)} ms`;
    }
    if (this.contextEl) {
      if (!context) {
        this.contextEl.textContent = 'Awaiting detection…';
      } else {
        this.contextEl.innerHTML = `<div class="ctx-title">${context.title}</div><div class="ctx-body">${context.body}</div>`;
      }
    }
  }

  private renderTopGlosses(snapshot: PhraseSnapshot) {
    const list = this.glossList;
    if (!list) return;
    list.innerHTML = '';
    snapshot.topGlosses.forEach((gloss) => {
      const row = document.createElement('div');
      row.className = 'gloss';
      const label = document.createElement('div');
      label.className = 'gloss-label';
      label.textContent = gloss.id;

      const quality = document.createElement('div');
      quality.className = 'quality';
      quality.innerHTML = [
        `<span class="badge">Hands ${Math.round(gloss.quality.hands * 100)}%</span>`,
        `<span class="badge">Face ${Math.round(gloss.quality.face * 100)}%</span>`,
        `<span class="badge">Pose ${Math.round(gloss.quality.pose * 100)}%</span>`
      ].join('');

      const score = document.createElement('div');
      score.className = 'bar';
      const span = document.createElement('span');
      span.style.width = `${Math.round(clamp(gloss.score) * 100)}%`;
      score.appendChild(span);

      const meta = document.createElement('div');
      meta.className = 'gloss-meta';
      meta.textContent = `${Math.round(gloss.score * 100)}% • ${gloss.latencyMs.toFixed(1)} ms`;

      row.appendChild(label);
      row.appendChild(quality);
      row.appendChild(score);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }

  private renderPhrases(snapshot: PhraseSnapshot) {
    const list = this.phraseList;
    if (!list) return;
    list.innerHTML = '';
    snapshot.phrases.forEach((phrase) => {
      const card = document.createElement('div');
      card.className = 'phrase';

      const header = document.createElement('div');
      header.className = 'phrase-header';

      const title = document.createElement('h3');
      title.textContent = phrase.title;

      const status = document.createElement('div');
      status.className = 'status';
      status.dataset.state = phrase.state;
      status.textContent = this.labelForState(phrase.state, phrase.confidence);

      header.appendChild(title);
      header.appendChild(status);

      const bar = document.createElement('div');
      bar.className = 'bar';
      const span = document.createElement('span');
      span.style.width = `${Math.round(clamp(phrase.confidence) * 100)}%`;
      bar.appendChild(span);

      const comps = document.createElement('div');
      comps.className = 'components';
      phrase.components.forEach((c) => {
        const comp = document.createElement('span');
        comp.className = 'badge';
        comp.textContent = `${c.gloss} ${Math.round(c.score * 100)}%`;
        comps.appendChild(comp);
      });

      card.appendChild(header);
      card.appendChild(bar);
      if (phrase.components.length) card.appendChild(comps);
      list.appendChild(card);
    });
  }

  private labelForState(state: PhraseState, confidence: number): string {
    switch (state) {
      case 'holding':
        return `Holding (${Math.round(confidence * 100)}%)`;
      case 'complete':
        return `Detected (${Math.round(confidence * 100)}%)`;
      case 'finalized':
        return `Finalized (${Math.round(confidence * 100)}%)`;
      case 'muted':
        return 'Guardrail mute';
      default:
        return 'Idle';
    }
  }

  private renderAffect(snapshot: PhraseSnapshot): void {
    if (this.affectEl) {
      const affect = snapshot.affect;
      if (!affect) {
        this.affectEl.textContent = 'Affect: n/a';
      } else {
        this.affectEl.textContent = `Affect: ${affect.bucket} (${Math.round(
          affect.confidence * 100
        )}%)`;
      }
    }
    if (this.handEl) {
      const present = snapshot.handPresence.present;
      this.handEl.textContent = present ? 'Hands: present' : 'Hands: absent';
    }
  }

  private renderGuardrail(snapshot: PhraseSnapshot): void {
    if (this.guardrailBadge) {
      this.guardrailBadge.textContent = snapshot.guardrail.muted
        ? 'Guardrail: muted'
        : 'Guardrail: clear';
    }
    if (this.guardrailLog) {
      if (!snapshot.guardrail.reasons.length) {
        this.guardrailLog.textContent = '';
      } else {
        this.guardrailLog.textContent = snapshot.guardrail.reasons.join(' • ');
      }
    }
  }

  private renderFinalized(snapshot: PhraseSnapshot): void {
    if (!this.finalizedEl) return;
    const fin = snapshot.finalized;
    if (!fin) {
      this.finalizedEl.style.display = 'none';
      return;
    }
    this.finalizedEl.style.display = 'block';
    this.finalizedEl.innerHTML = `<div style="font-weight:700;">${fin.title}</div><div style="font-size:12px; opacity:0.8;">${Math.round(
      fin.confidence * 100
    )}% • finalized on hand drop</div>`;
  }

  private renderMic(extras?: UIExtras): void {
    if (!this.micEl || !this.modeEl) return;
    const mic = extras?.micStatus ?? 'unavailable';
    const mode = extras?.mode ?? 'asl+audio';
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

  private renderMotion(extras?: UIExtras): void {
    if (!this.motionEl) return;
    const m = extras?.motion;
    if (!m) {
      this.motionEl.textContent = 'No pose data yet.';
      return;
    }
    const vis = m.visibilityOk ? 'visible' : 'low-visibility';
    this.motionEl.innerHTML = `
      <div>Head turn: ${m.headTurnDeg.toFixed(1)}°</div>
      <div>Head tilt: ${m.headTiltDeg.toFixed(1)}°</div>
      <div>Torso lean: ${m.torsoLeanDeg.toFixed(1)}°</div>
      <div>Motion energy: ${Math.round(m.motionEnergy * 100)}%</div>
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
          if (typeof g.intensity === 'number') parts.push(`i${Math.round(g.intensity * 100)}%`);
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
}
