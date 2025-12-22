import type { PhraseDefinition } from './schema';

export const samplePhrases: PhraseDefinition[] = [
  {
    id: 'greeting',
    title: 'Greeting phrase',
    components: [
      { gloss: 'HELLO', holdMs: 300, handConfidence: 0.7 },
      { gloss: 'WHAT', holdMs: 300 }
    ],
    allowCoarticulation: true,
    maxGapMs: 500,
    affect: { allowed: ['neutral', 'positive'], minConfidence: 0.1 },
    finalizeOnHandDrop: true,
    cooloffMs: 600
  }
];
