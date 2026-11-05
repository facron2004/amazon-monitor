const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

export function reviewSearchTokens(text: string): string[] {
  return [...new Set([...segmenter.segment(text)].filter((part) => part.isWordLike).map((part) => part.segment))];
}
