import type { PhraseSnapshot } from './phrase-builder';

function clamp(v: number, min = 0, max = 1) {
  return Math.min(max, Math.max(min, v));
}

export class PhraseUI {
  private phraseEls: Record<string, { status: HTMLElement; bar: HTMLElement }> = {};

  constructor() {
    this.phraseEls = {
      hello: this.getEls('phrase-hello'),
      friend: this.getEls('phrase-friend')
    };
  }

  render(snapshot: PhraseSnapshot) {
    snapshot.phrases.forEach((phrase) => {
      const el = this.phraseEls[phrase.id];
      if (!el) return;
      const pct = clamp(phrase.confidence) * 100;
      el.bar.style.width = `${pct}%`;
      el.status.dataset.state = phrase.state;
      el.status.textContent = this.labelForState(phrase.state, phrase.confidence);
    });
  }

  private getEls(id: string) {
    const root = document.getElementById(id);
    if (!root) return { status: document.createElement('div'), bar: document.createElement('div') };
    return {
      status: root.querySelector('.status') as HTMLElement,
      bar: (root.querySelector('.bar span') as HTMLElement) ?? document.createElement('span')
    };
  }

  private labelForState(state: string, confidence: number): string {
    switch (state) {
      case 'holding':
        return `Holding (${Math.round(confidence * 100)}%)`;
      case 'complete':
        return `Detected (${Math.round(confidence * 100)}%)`;
      default:
        return 'Idle';
    }
  }
}
