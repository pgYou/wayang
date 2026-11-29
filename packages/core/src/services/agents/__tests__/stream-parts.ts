/**
 * The live part of a streamText result: `fullStream`. streamLoop reads only
 * this while the model is working (everything else — text, usage, steps — is
 * awaited once the stream is over), so a mock has to provide it. The mocks
 * here keep yielding plain text chunks and are wrapped into `text-delta`
 * parts, which is what the SDK emits for them.
 */

type TextDelta = { type: 'text-delta'; text: string };

/** Wrap a generator the test drives itself (delays, aborts, onStepFinish). */
export function asParts(chunks: AsyncIterable<string>): AsyncIterable<TextDelta> {
  return (async function* () {
    for await (const text of chunks) yield { type: 'text-delta' as const, text };
  })();
}

/** A finished-answer stream: the chunks in order. */
export function textParts(...chunks: string[]): AsyncIterable<TextDelta> {
  return asParts(
    (async function* () {
      for (const text of chunks) yield text;
    })(),
  );
}

/** The thinking phase that precedes the text on reasoning models. */
export function reasoningParts(...chunks: string[]): AsyncIterable<{ type: 'reasoning-delta'; text: string }> {
  return (async function* () {
    for (const text of chunks) yield { type: 'reasoning-delta' as const, text };
  })();
}
