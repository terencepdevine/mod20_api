/**
 * True when rich text HTML has visible text. An empty editor sends "<p></p>",
 * which counts as no text.
 */
export const hasRichText = (html: string | null | undefined): boolean =>
  !!html && html.replace(/<[^>]*>|&nbsp;/g, '').trim().length > 0;
