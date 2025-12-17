export type Handedness = 'left' | 'right' | 'both' | 'either';
export type AffectExpectation = 'neutral' | 'question' | 'positive' | 'emphasis';
export type Sensitivity = 'none' | 'low' | 'high';

export interface VocabularyEntry {
  id: string;
  gloss: string;
  english: string[];
  category: 'core' | 'noun' | 'verb' | 'modifier' | 'phrase';
  handedness: Handedness;
  tags?: string[];
  notes?: string;
}

export interface PhraseComponent {
  gloss: string;
  holdMs?: number;
  handConfidence?: number;
  faceConfidence?: number;
  poseConfidence?: number;
}

export interface PhraseDefinition {
  id: string;
  title: string;
  components: PhraseComponent[];
  allowCoarticulation?: boolean;
  maxGapMs?: number;
  affect?: {
    required?: AffectExpectation[];
    allowed?: AffectExpectation[];
    forbid?: AffectExpectation[];
    minConfidence?: number;
    weight?: number;
  };
  sensitivity?: Sensitivity;
  finalizeOnHandDrop?: boolean;
  cooloffMs?: number;
}
