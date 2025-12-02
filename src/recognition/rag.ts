export interface RagEntry {
  gloss: string;
  english: string[];
  notes?: string;
  examples?: string[];
  category?: string;
  handedness?: string;
}

export interface RagResult {
  entry: RagEntry;
  score: number;
}

interface RagStore {
  entries: RagEntry[];
}

/**
 * Lightweight client-side RAG helper. Loads a small JSON glossary and performs a
 * simple similarity search (fallbacks to exact match if vectors are absent).
 */
export class RagHelper {
  private store: RagStore | null = null;
  private loading: Promise<void> | null = null;

  constructor(private glossaryUrl = '/rag/asl-lex.json') {}

  async ensureLoaded(): Promise<void> {
    if (this.store) return;
    if (!this.loading) {
      this.loading = this.load();
    }
    await this.loading;
  }

  async lookup(gloss: string): Promise<RagResult | null> {
    await this.ensureLoaded();
    if (!this.store) return null;
    const normalized = gloss.trim().toUpperCase();
    const exact = this.store.entries.find((e) => e.gloss.toUpperCase() === normalized);
    if (exact) return { entry: exact, score: 1 };

    // Fallback: find closest by simple string overlap.
    const scored = this.store.entries
      .map((e) => ({ entry: e, score: similarity(normalized, e.gloss.toUpperCase()) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best || best.score < 0.2) return null;
    return best;
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch(this.glossaryUrl);
      if (!res.ok) throw new Error(`Failed to load RAG glossary: ${res.status}`);
      const json = (await res.json()) as RagStore;
      this.store = json;
    } catch (err) {
      console.error('RAG load failed', err);
      this.store = { entries: [] };
    }
  }
}

function similarity(a: string, b: string): number {
  const setA = new Set(a.split(/[\s-]+/));
  const setB = new Set(b.split(/[\s-]+/));
  let overlap = 0;
  setA.forEach((token) => {
    if (setB.has(token)) overlap += 1;
  });
  const denom = Math.max(setA.size, setB.size, 1);
  return overlap / denom;
}
