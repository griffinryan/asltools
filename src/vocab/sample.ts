import type { PhraseDefinition, VocabularyEntry } from './schema';

export const sampleVocabulary: VocabularyEntry[] = [
  {
    id: 'hello',
    gloss: 'HELLO',
    english: ['hello', 'hi'],
    category: 'core',
    handedness: 'either'
  },
  {
    id: 'thank-you',
    gloss: 'THANK-YOU',
    english: ['thank you', 'thanks'],
    category: 'core',
    handedness: 'either'
  },
  {
    id: 'what',
    gloss: 'WHAT',
    english: ['what'],
    category: 'core',
    handedness: 'either'
  }
];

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
