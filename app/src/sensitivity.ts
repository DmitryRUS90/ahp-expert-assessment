import { ranksFromScores, type evaluateHierarchy } from "./ahp.ts";

/*
 * Sensitivity of the group ranking to criterion weights (spec 7.8). One weight at a time is moved from 0 to 1;
 * the experts' answers about the alternatives stay as they are.
 *
 * t is the group (mean) weight of the varied criterion, w̄ its calculated value. Every expert's weight vector w is
 * moved along a straight line: towards "all weight on this criterion" when t > w̄, and towards the same expert's
 * other weights (renormalised) when t < w̄. Weights stay non-negative with sum 1, their mean equals t, and at
 * t = w̄ the published result is reproduced. Group scores are therefore linear on [0, w̄] and on [w̄, 1], so the
 * points where the order changes are computed exactly, not found by sampling.
 */

export type ExpertProfile = ReturnType<typeof evaluateHierarchy>;

export interface SensitivityFactor {
  id: string;
  title: string;
  /** Set for a subcriterion: its weight is varied inside this criterion. */
  parentTitle: string | null;
  baseWeight: number;
  /** Ascending weight; `from` leads just below the point, `to` just above it. */
  leaderChanges: Array<{ weight: number; from: string[]; to: string[] }>;
  orderChangeCount: number;
  scenarios: Array<{ weight: number; isBase: boolean; scores: number[]; ranks: number[] }>;
}

export interface SensitivityReport {
  varied: "criterion_weights";
  alternatives: Array<{ id: string; title: string; score: number; rank: number }>;
  /** Neighbours in the ranking whose scores differ by less than CLOSE_GAP of the larger one. */
  closePairs: Array<{ first: string; second: string; gap: number; relativeGap: number }>;
  closeGapThreshold: number;
  /** When there are more alternatives, order changes are counted only among the best ones. */
  orderScope: number | null;
  factors: SensitivityFactor[];
}

const CLOSE_GAP = 0.05;
const ORDER_LIMIT = 30;
const EPS = 1e-12;
const GRID = [0, 0.25, 0.5, 0.75, 1];

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const ranksOf = (scores: number[]) => {
  // Scores equal within rounding noise share a rank.
  return ranksFromScores(scores.map((score) => Math.round(score * 1e10) / 1e10));
};

/** Moves weight vector `w` so that the mean over experts of component `j` becomes t. */
function shifted(w: number[], j: number, t: number, base: number): number[] {
  if (t >= base) {
    const step = base >= 1 ? 0 : (t - base) / (1 - base);
    return w.map((value, index) => value + step * ((index === j ? 1 : 0) - value));
  }
  const step = (base - t) / base;
  const rest = 1 - w[j];
  return w.map((value, index) => {
    const target = index === j ? 0 : rest > EPS ? value / rest : 1 / (w.length - 1);
    return value + step * (target - value);
  });
}

/** Points inside (lo, hi) where two of the straight lines given by their end values cross. */
function crossings(lo: number, hi: number, atLo: number[], atHi: number[], indices: number[]): number[] {
  const points: number[] = [];
  for (let a = 0; a < indices.length; a += 1) for (let b = a + 1; b < indices.length; b += 1) {
    const d0 = atLo[indices[a]] - atLo[indices[b]];
    const d1 = atHi[indices[a]] - atHi[indices[b]];
    if ((d0 > EPS && d1 < -EPS) || (d0 < -EPS && d1 > EPS)) points.push(lo + (hi - lo) * d0 / (d0 - d1));
  }
  return points;
}

function analyseFactor(weightsByExpert: number[][], j: number, scoreOf: (weights: number[][]) => number[], titles: string[], orderIndices: number[]) {
  const base = mean(weightsByExpert.map((w) => w[j]));
  const scoresAt = (t: number) => scoreOf(weightsByExpert.map((w) => shifted(w, j, t, base)));
  const knots = [0, base, 1];
  const knotScores = knots.map(scoresAt);

  const leaderPoints = [...knots], orderPoints = [...knots];
  for (let segment = 0; segment < 2; segment += 1) {
    const [lo, hi, atLo, atHi] = [knots[segment], knots[segment + 1], knotScores[segment], knotScores[segment + 1]];
    if (hi - lo <= EPS) continue;
    // A line that is below another one at both ends can never lead inside the segment.
    const candidates = titles.map((_, i) => i).filter((i) => !atLo.some((_, k) => atLo[k] > atLo[i] + EPS && atHi[k] > atHi[i] + EPS));
    leaderPoints.push(...crossings(lo, hi, atLo, atHi, candidates));
    orderPoints.push(...crossings(lo, hi, atLo, atHi, orderIndices));
  }

  // Compares what holds in neighbouring intervals; a point is a change only if the two differ.
  const changes = <T>(points: number[], stateAt: (t: number) => T, same: (a: T, b: T) => boolean) => {
    const sorted = points.sort((a, b) => a - b).filter((point, i, all) => i === 0 || point - all[i - 1] > 1e-9);
    const found: Array<{ weight: number; from: T; to: T }> = [];
    let previous: T | undefined;
    for (let i = 0; i + 1 < sorted.length; i += 1) {
      const state = stateAt((sorted[i] + sorted[i + 1]) / 2);
      if (previous !== undefined && !same(previous, state)) found.push({ weight: sorted[i], from: previous, to: state });
      previous = state;
    }
    return found;
  };
  const sameList = (a: Array<string | number>, b: Array<string | number>) => a.length === b.length && a.every((value, i) => value === b[i]);
  const leadersAt = (t: number) => { const ranks = ranksOf(scoresAt(t)); const best = Math.min(...ranks); return titles.filter((_, i) => ranks[i] === best); };
  const orderAt = (t: number) => { const scores = scoresAt(t); return ranksOf(orderIndices.map((i) => scores[i])); };

  const grid = [...GRID.filter((value) => Math.abs(value - base) > 1e-9), base].sort((a, b) => a - b);
  return {
    baseWeight: base,
    leaderChanges: changes(leaderPoints, leadersAt, sameList),
    orderChangeCount: changes(orderPoints, orderAt, sameList).length,
    scenarios: grid.map((weight) => { const scores = scoresAt(weight); return { weight, isBase: weight === base, scores, ranks: ranksOf(scores) }; }),
  };
}

export function analyzeSensitivity(profiles: ExpertProfile[]): SensitivityReport {
  const first = profiles[0];
  const alternatives = first.result.alternatives.map(({ id, title }) => ({ id, title }));
  const titles = alternatives.map((item) => item.title);
  const byId = (profile: ExpertProfile) => new Map(profile.result.alternatives.map((item) => [item.id, item.score]));
  const lookups = profiles.map(byId);
  const baseScores = alternatives.map(({ id }) => mean(lookups.map((scores) => scores.get(id)!)));
  const baseRanks = ranksOf(baseScores);
  const order = alternatives.map((_, i) => i).sort((a, b) => baseScores[b] - baseScores[a]);
  const orderIndices = order.slice(0, ORDER_LIMIT);

  // Per expert: score of every alternative on every top-level criterion.
  const criterionScores = profiles.map((profile) => first.criteria.map((criterion) => {
    const leaves = profile.leaves.filter((leaf) => leaf.criterionId === criterion.id);
    return alternatives.map(({ id }) => leaves.reduce((sum, leaf) => sum + leaf.localWeight * leaf.scores[id], 0));
  }));
  const topWeights = profiles.map((profile) => profile.criteria.map((criterion) => criterion.weight));
  const groupScores = (weights: number[][], scores: number[][][]) =>
    alternatives.map((_, a) => mean(weights.map((w, i) => w.reduce((sum, value, c) => sum + value * scores[i][c][a], 0))));

  const factors: SensitivityFactor[] = [];
  if (first.criteria.length > 1) first.criteria.forEach((criterion, j) => {
    factors.push({ id: criterion.id, title: criterion.title, parentTitle: null, ...analyseFactor(topWeights, j, (weights) => groupScores(weights, criterionScores), titles, orderIndices) });
  });
  first.criteria.forEach((criterion, c) => {
    const children = first.leaves.filter((leaf) => leaf.criterionId === criterion.id);
    if (children.length < 2) return;
    const local = profiles.map((profile) => profile.leaves.filter((leaf) => leaf.criterionId === criterion.id).map((leaf) => leaf.localWeight));
    children.forEach((child, j) => {
      const scoreOf = (weights: number[][]) => groupScores(topWeights, profiles.map((profile, i) => {
        const leaves = profile.leaves.filter((leaf) => leaf.criterionId === criterion.id);
        const rows = [...criterionScores[i]];
        rows[c] = alternatives.map(({ id }) => leaves.reduce((sum, leaf, k) => sum + weights[i][k] * leaf.scores[id], 0));
        return rows;
      }));
      factors.push({ id: child.id, title: child.title, parentTitle: criterion.title, ...analyseFactor(local, j, scoreOf, titles, orderIndices) });
    });
  });

  const closePairs = order.slice(1).flatMap((index, i) => {
    const above = order[i];
    const gap = baseScores[above] - baseScores[index];
    const relativeGap = baseScores[above] > 0 ? gap / baseScores[above] : 0;
    return relativeGap < CLOSE_GAP ? [{ first: titles[above], second: titles[index], gap, relativeGap }] : [];
  });

  return {
    varied: "criterion_weights",
    alternatives: alternatives.map((item, i) => ({ ...item, score: baseScores[i], rank: baseRanks[i] })),
    closePairs,
    closeGapThreshold: CLOSE_GAP,
    orderScope: alternatives.length > ORDER_LIMIT ? ORDER_LIMIT : null,
    factors,
  };
}
