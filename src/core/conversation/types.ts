export interface ConversationAffect {
  bucket?: string;
  confidence?: number;
  valence?: number;
  arousal?: number;
}

export interface ConversationMotion {
  headTiltDeg?: number;
  headTurnDeg?: number;
  torsoLeanDeg?: number;
  motionEnergy?: number;
  visibilityOk?: boolean;
}

export interface ConversationContextTurn {
  role: 'user' | 'assistant';
  text: string;
  emotion?: string;
}

export interface ConversationObservation {
  transcript: string;
  asrConfidence: number;
  isFinal: boolean;
  affect?: ConversationAffect | null;
  motion?: ConversationMotion | null;
  mode: 'asl+audio' | 'audio-only';
  guardrailMuted?: boolean;
  guardrailReasons?: string[];
  latencyBudgetMs?: number;
  contextWindow?: ConversationContextTurn[];
}

export interface ProsodyPlan {
  speakingRate: number;
  volumeDeltaDb: number;
  pauses: Array<{ pos: number; ms: number }>;
  emphasisTokens: string[];
}

export interface GesturePlan {
  type: string;
  hand?: 'left' | 'right' | 'both';
  intensity?: number;
  durationMs?: number;
  timingHint?: string;
}

export interface AnimationPlan {
  tempo?: number;
  gestures?: GesturePlan[];
  head?: { type: string; count?: number };
  gaze?: { target: string; dwellMs?: number };
  posture?: { openness?: number; lean?: string };
  facial?: Record<string, number>;
}

export interface SafetyPlan {
  blocked: boolean;
  reason?: string;
  fallbackText?: string;
}

export interface ConversationResponse {
  reply: string;
  emotion?: { primary?: string; valence?: number; arousal?: number; confidence?: number };
  prosody?: ProsodyPlan;
  animation?: AnimationPlan;
  safety?: SafetyPlan;
  debug?: string;
}

export interface ConversationResult {
  response: ConversationResponse;
  raw: unknown;
  latencyMs: number;
}
