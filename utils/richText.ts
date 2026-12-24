import sanitizeHtml from 'sanitize-html';

const AppError = require('./appError');

const ALIGNMENTS = [/^left$/, /^center$/, /^right$/, /^justify$/];
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

/**
 * What the TipTap editor (mod20_client TextEditor: StarterKit 3, Image,
 * TextAlign) can produce, and nothing else. Scripts, event handlers,
 * javascript: and data: URLs and other styles are removed.
 */
const RICH_TEXT_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...HEADINGS, 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img'],
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'width', 'height', 'class'],
    ol: ['start'],
    code: ['class'],
    blockquote: ['class'],
    p: ['style'],
    ...Object.fromEntries(HEADINGS.map((tag) => [tag, ['class', 'style']]))
  },
  allowedClasses: {
    ...Object.fromEntries(HEADINGS.map((tag) => [tag, ['tiptap-heading']])),
    blockquote: ['tiptap-blockquote'],
    img: ['tiptap-image'],
    code: ['language-*']
  },
  allowedStyles: {
    ...Object.fromEntries([...HEADINGS, 'p'].map((tag) => [tag, { 'text-align': ALIGNMENTS }]))
  },
  // Relative URLs are always allowed; these are the schemes for the rest
  allowedSchemes: ['http', 'https'],
  allowedSchemesByTag: { a: ['http', 'https', 'mailto'] },
  allowProtocolRelative: false,
  transformTags: {
    // A link opening a new tab can't reach back into this one
    a: (tagName, attribs) =>
      attribs.target === '_blank' ? { tagName, attribs: { ...attribs, rel: 'noopener noreferrer' } } : { tagName, attribs }
  }
};

/**
 * Rich text HTML reduced to what the editor can produce. The output is
 * written the way the editor writes it ("<br>", "text-align: center;"), so
 * clean HTML comes back unchanged. Text and attribute values are escaped, so
 * " />" and style="text-align:" only appear in tags.
 */
export const cleanRichText = (html: string): string =>
  sanitizeHtml(html, RICH_TEXT_OPTIONS)
    .replace(/ \/>/g, '>')
    .replace(/style="text-align:(\w+)"/g, 'style="text-align: $1;"');

/**
 * True when rich text HTML has content: visible text or an image. An empty
 * editor sends "<p></p>", which counts as none.
 */
export const hasRichText = (html: string | null | undefined): boolean =>
  !!html && (/<img\b/i.test(html) || html.replace(/<[^>]*>|&nbsp;/g, '').trim().length > 0);

/**
 * A rich text field from a request, cleaned and trimmed; undefined when it's
 * empty or left out. Anything other than text (null included: fields that
 * clear with null check for it first) is a 400 naming label.
 */
export const parseRichText = (value: unknown, label: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new AppError(`${label} must be rich text (an HTML string)`, 400);
  const cleaned = cleanRichText(value).trim();
  return hasRichText(cleaned) ? cleaned : undefined;
};
