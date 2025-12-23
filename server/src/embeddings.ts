interface EmbeddingResponse {
  data: Array<{ embedding: number[] }>;
}

const DEFAULT_MODEL = 'text-embedding-3-small';

export function toVectorSql(values: number[]): string {
  const formatted = values.map((value) => Number(value).toFixed(6)).join(',');
  return `[${formatted}]`;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is required for embeddings');
  }
  const model = process.env.OPENAI_EMBEDDING_MODEL ?? DEFAULT_MODEL;

  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({ model, input: texts })
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Embedding request failed: ${response.status} ${message}`);
  }

  const json = (await response.json()) as EmbeddingResponse;
  return json.data.map((item) => item.embedding);
}
