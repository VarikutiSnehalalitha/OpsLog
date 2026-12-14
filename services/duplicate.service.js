'use strict';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'and', 'or', 'but',
  'it', 'its', 'this', 'that', 'these', 'those', 'has', 'have', 'had',
  'from', 'by', 'as', 'into', 'about', 'after', 'before', 'during',
  'there', 'here', 'when', 'where', 'while', 'which', 'who', 'what',
  'can', 'could', 'would', 'should', 'will', 'may', 'might', 'must',
  'not', 'no', 'very', 'just', 'still', 'also', 'our', 'we', 'my',
]);

function normalizeStem(token) {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ied')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function tokenize(text) {
  if (!text || typeof text !== 'string') return [];
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  const tokens = cleaned
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t))
    .map(normalizeStem);

  return [...new Set(tokens)];
}

function computeTokenSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) {
    return { score: 0, matchedTokens: [] };
  }

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const matchedTokens = [];

  for (const token of setA) {
    if (setB.has(token)) {
      matchedTokens.push(token);
    }
  }

  if (matchedTokens.length === 0) {
    return { score: 0, matchedTokens: [] };
  }

  const unionSize = new Set([...setA, ...setB]).size;
  const jaccard = matchedTokens.length / unionSize;
  const dice = (2 * matchedTokens.length) / (setA.size + setB.size);
  const score = Number((0.45 * jaccard + 0.55 * dice).toFixed(3));

  return { score, matchedTokens };
}

function findPotentialDuplicates(db, { description, categoryId = null, excludeProblemId = null, threshold = null, limit = 5 }) {
  const queryTokens = tokenize(description);
  if (queryTokens.length === 0) return [];

  let configuredThreshold = threshold;
  if (configuredThreshold === null || configuredThreshold === undefined) {
    const setting = db.prepare("SELECT value FROM application_settings WHERE key = 'duplicate_threshold'").get();
    const parsed = setting ? parseFloat(setting.value) : 0.25;
    configuredThreshold = Number.isFinite(parsed) ? parsed : 0.25;
  }

  const candidates = db
    .prepare(`
      SELECT
        p.id,
        p.issue_id,
        p.description,
        p.category_id,
        c.name AS category_name,
        p.subcategory,
        p.priority,
        p.status,
        p.created_at
      FROM problems p
      JOIN categories c ON c.id = p.category_id
      WHERE p.status != 'Resolved'
        AND p.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')
      ORDER BY p.created_at DESC
      LIMIT 250
    `)
    .all();

  const matches = [];

  for (const candidate of candidates) {
    if (excludeProblemId && candidate.id === excludeProblemId) continue;

    const candidateTokens = tokenize(candidate.description);
    const { score, matchedTokens } = computeTokenSimilarity(queryTokens, candidateTokens);

    if (matchedTokens.length === 0) continue;

    const categoryBoost = categoryId && Number(categoryId) === Number(candidate.category_id) ? 0.08 : 0;
    const adjustedScore = Number(Math.min(1, score + categoryBoost).toFixed(3));

    if (adjustedScore >= configuredThreshold && (matchedTokens.length >= 2 || adjustedScore >= 0.4)) {
      matches.push({
        id: candidate.id,
        issue_id: candidate.issue_id,
        description: candidate.description,
        category_id: candidate.category_id,
        category_name: candidate.category_name,
        subcategory: candidate.subcategory,
        priority: candidate.priority,
        status: candidate.status,
        created_at: candidate.created_at,
        similarity_score: adjustedScore,
        similarity_percent: Math.round(adjustedScore * 100),
        matched_tokens: matchedTokens,
      });
    }
  }

  matches.sort((a, b) => b.similarity_score - a.similarity_score);
  return matches.slice(0, limit);
}

module.exports = {
  tokenize,
  computeTokenSimilarity,
  findPotentialDuplicates,
};
