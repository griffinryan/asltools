import type { TrackerBuffers } from '../tracking/tracker';

export interface RecognizerInitMessage {
  type: 'init';
  buffers: TrackerBuffers;
  config?: RecognizerConfig;
}

export interface RecognizerStopMessage {
  type: 'stop';
}

export interface RecognizerConfig {
  maxHz?: number;
  minConfidence?: number;
  modelUrl?: string;
  labels?: string[];
}

export type RecognizerInboundMessage = RecognizerInitMessage | RecognizerStopMessage;

export interface GlossHypothesis {
  id: string;
  score: number;
  startedAt: number;
  endedAt: number;
  latencyMs: number;
  quality: {
    hands: number;
    face: number;
    pose: number;
  };
}

export interface RecognizerOutboundMessage {
  type: 'hypotheses';
  at: number;
  hypotheses: GlossHypothesis[];
}
