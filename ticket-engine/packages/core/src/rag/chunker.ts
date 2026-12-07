import type { DocumentChunk, TicketTier } from './types.js';

export interface ChunkerOptions {
  /** Target chunk size in tokens (~4 chars/token). Defaults to 400. */
  targetTokens?: number;
  /** Overlap between consecutive chunks in tokens. Defaults to 50. */
  overlapTokens?: number;
  /** Characters per token heuristic. Defaults to 4. */
  charsPerToken?: number;
}

const VALID_TIERS = new Set<TicketTier>(['STANDARD', 'VIP', 'ALL']);
const SEPARATORS = ['\n\n', '\n', '. ', ' ', ''];

function parseTicketTier(raw: string | undefined, fallback: TicketTier): TicketTier {
  if (!raw) return fallback;
  const normalized = raw.trim().toUpperCase() as TicketTier;
  return VALID_TIERS.has(normalized) ? normalized : fallback;
}

/**
 * Extracts optional YAML frontmatter `ticket_tier` and splits the markdown body
 * into tier-scoped sections using `<!-- ticket_tier: STANDARD|VIP|ALL -->` markers.
 */
function splitByTierSections(
  markdown: string
): Array<{ ticketTier: TicketTier; body: string }> {
  let defaultTier: TicketTier = 'ALL';
  let content = markdown.replace(/\r\n/g, '\n');

  const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---\n?/);
  if (frontmatterMatch) {
    const tierLine = frontmatterMatch[1].match(/^ticket_tier:\s*(.+)$/im);
    if (tierLine) {
      defaultTier = parseTicketTier(tierLine[1], 'ALL');
    }
    content = content.slice(frontmatterMatch[0].length);
  }

  const markerRegex = /<!--\s*ticket_tier:\s*(STANDARD|VIP|ALL)\s*-->/gi;
  const sections: Array<{ ticketTier: TicketTier; body: string }> = [];

  let currentTier: TicketTier = defaultTier;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = markerRegex.exec(content)) !== null) {
    const slice = content.slice(lastIndex, match.index).trim();
    if (slice.length > 0) {
      sections.push({ ticketTier: currentTier, body: slice });
    }
    currentTier = parseTicketTier(match[1], defaultTier);
    lastIndex = match.index + match[0].length;
  }

  const trailing = content.slice(lastIndex).trim();
  if (trailing.length > 0) {
    sections.push({ ticketTier: currentTier, body: trailing });
  }

  return sections;
}

/**
 * Recursively splits text using progressively finer separators until every piece
 * fits within maxChars.
 */
function recursiveSplit(text: string, maxChars: number, sepIndex = 0): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars || sepIndex >= SEPARATORS.length) {
    if (trimmed.length <= maxChars) return [trimmed];
    const hardSlices: string[] = [];
    for (let i = 0; i < trimmed.length; i += maxChars) {
      hardSlices.push(trimmed.slice(i, i + maxChars));
    }
    return hardSlices;
  }

  const sep = SEPARATORS[sepIndex];
  const parts = sep === '' ? [trimmed] : trimmed.split(sep);
  const chunks: string[] = [];
  let current = '';

  for (const part of parts) {
    const candidate = current ? `${current}${sep}${part}` : part;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      if (part.length > maxChars) {
        chunks.push(...recursiveSplit(part, maxChars, sepIndex + 1));
      } else {
        current = part;
      }
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

/**
 * Applies character-level overlap from the tail of the previous chunk to the
 * start of the next chunk, keeping each chunk bounded by maxChars.
 */
function applyOverlap(pieces: string[], maxChars: number, overlapChars: number): string[] {
  if (pieces.length <= 1 || overlapChars <= 0) {
    return pieces;
  }

  const result: string[] = [pieces[0]];
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1];
    const tail = prev.slice(-overlapChars).trimStart();
    const combined = tail ? `${tail}\n${pieces[i]}` : pieces[i];
    result.push(combined.length <= maxChars ? combined : pieces[i]);
  }
  return result;
}

/**
 * Chunks a Markdown policy document into ~400-token chunks with 50-token overlap,
 * preserving `source_doc` and `ticket_tier` metadata.
 */
export function chunkMarkdownDocument(
  sourceDoc: string,
  markdown: string,
  options: ChunkerOptions = {}
): DocumentChunk[] {
  const charsPerToken = options.charsPerToken ?? 4;
  const maxChars = (options.targetTokens ?? 400) * charsPerToken;
  const overlapChars = (options.overlapTokens ?? 50) * charsPerToken;

  const sections = splitByTierSections(markdown);
  const allChunks: DocumentChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    const rawPieces = recursiveSplit(section.body, maxChars);
    const overlapped = applyOverlap(rawPieces, maxChars, overlapChars);

    for (const content of overlapped) {
      allChunks.push({
        sourceDoc,
        chunkIndex: chunkIndex++,
        ticketTier: section.ticketTier,
        content,
      });
    }
  }

  return allChunks;
}
