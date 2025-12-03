import type { PhraseSnapshot, PhraseState } from './phrase-builder';

function clamp(v: number, min = 0, max = 1) {
  return Math.min(max, Math.max(min, v));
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
  }

  render(snapshot: PhraseSnapshot, latencyMs?: number, context?: { title: string; body: string }) {
    this.renderTopGlosses(snapshot);
    this.renderPhrases(snapshot);
    this.renderAffect(snapshot);
    this.renderFinalized(snapshot);
    this.renderGuardrail(snapshot);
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
}
