type SpeechStatus = 'off' | 'listening' | 'unavailable' | 'error';

export interface TranscriptUpdate {
  text: string;
  isFinal: boolean;
  confidence: number;
}

interface SpeechOptions {
  lang?: string;
  onStatus?: (status: SpeechStatus) => void;
  onTranscript?: (update: TranscriptUpdate) => void;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

declare global {
  interface Window {
    webkitSpeechRecognition?: SpeechRecognitionCtor;
    SpeechRecognition?: SpeechRecognitionCtor;
  }
}

/**
 * Thin wrapper around the Web Speech API. Bias-only by default: emits transcripts and confidence,
 * but does not take ownership of UI. Auto-restarts on end unless explicitly stopped.
 */
export class SpeechCapture {
  private recognition: SpeechRecognitionInstance | null = null;
  private listening = false;
  private readonly onStatus?: (status: SpeechStatus) => void;
  private readonly onTranscript?: (update: TranscriptUpdate) => void;
  private readonly lang: string;
  private readonly supported: boolean;

  constructor(options: SpeechOptions = {}) {
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.lang = options.lang ?? 'en-US';
    this.supported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!this.supported) {
      this.onStatus?.('unavailable');
    }
  }

  start(): void {
    if (!this.supported || this.listening) return;
    const ctor = (window.SpeechRecognition || window.webkitSpeechRecognition) as
      | SpeechRecognitionCtor
      | undefined;
    if (!ctor) return;
    const rec = new ctor();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event: any) => {
      if (!event.results?.length) return;
      const last = event.results[event.results.length - 1];
      const alt = last[0];
      const text = alt?.transcript?.trim() ?? '';
      const confidence = typeof alt?.confidence === 'number' ? alt.confidence : 0.5;
      const isFinal = last.isFinal;
      if (text) {
        this.onTranscript?.({ text, isFinal, confidence });
      }
    };

    rec.onerror = () => {
      this.onStatus?.('error');
      this.listening = false;
    };

    rec.onend = () => {
      this.listening = false;
      // Auto-restart unless explicitly stopped.
      if (this.recognition) {
        this.start();
      }
    };

    try {
      rec.start();
      this.recognition = rec;
      this.listening = true;
      this.onStatus?.('listening');
    } catch (err) {
      console.warn('SpeechRecognition failed to start', err);
      this.onStatus?.('error');
    }
  }

  stop(): void {
    this.listening = false;
    if (this.recognition) {
      try {
        this.recognition.onresult = null;
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this.onStatus?.('off');
  }
}
