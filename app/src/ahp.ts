export type PairwiseAnalysis = {
  weights: number[];
  lambdaMax: number;
  ci: number | null;
  cr: number | null;
  crStatus: "available" | "not_applicable" | "ri_unavailable";
  consistencyWarning: boolean;
  iterations: number;
};

export class AHPValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AHPValidationError";
  }
}

// Saaty RI values used by the accepted MVP specification (matrix orders 3–22).
export const RANDOM_INDEX: Readonly<Record<number, number>> = Object.freeze({
  3: 0.58,
  4: 0.9,
  5: 1.12,
  6: 1.24,
  7: 1.32,
  8: 1.41,
  9: 1.45,
  10: 1.49,
  11: 1.51,
  12: 1.48,
  13: 1.56,
  14: 1.57,
  15: 1.59,
  16: 1.5978,
  17: 1.6086,
  18: 1.6181,
  19: 1.6265,
  20: 1.6341,
  21: 1.6409,
  22: 1.647,
});

const RECIPROCITY_TOLERANCE = 1e-8;
const DIAGONAL_TOLERANCE = 1e-8;
const CONVERGENCE_TOLERANCE = 1e-12;
const MAX_POWER_ITERATIONS = 10_000;
const CONSISTENCY_WARNING_THRESHOLD = 0.1;

function validatePairwiseMatrix(matrix: number[][]): number {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    throw new AHPValidationError("Матрица должна содержать хотя бы один элемент.");
  }

  const n = matrix.length;
  for (let i = 0; i < n; i += 1) {
    if (!Array.isArray(matrix[i]) || matrix[i].length !== n) {
      throw new AHPValidationError("Матрица должна быть квадратной.");
    }

    for (let j = 0; j < n; j += 1) {
      const value = matrix[i][j];
      if (!Number.isFinite(value) || value <= 0) {
        throw new AHPValidationError("Все элементы матрицы должны быть конечными положительными числами.");
      }
      if (i === j && Math.abs(value - 1) > DIAGONAL_TOLERANCE) {
        throw new AHPValidationError("Диагональ попарной матрицы должна состоять из единиц.");
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (Math.abs(matrix[i][j] * matrix[j][i] - 1) > RECIPROCITY_TOLERANCE) {
        throw new AHPValidationError("Матрица должна быть взаимно обратной: a[j][i] = 1 / a[i][j].");
      }
    }
  }

  return n;
}

function normalize(values: number[]): number[] {
  const sum = values.reduce((total, value) => total + value, 0);
  if (!Number.isFinite(sum) || sum <= 0) {
    throw new AHPValidationError("Невозможно нормировать вектор приоритетов.");
  }
  return values.map((value) => value / sum);
}

/** Calculates the principal right eigenvector by the power method. */
export function analyzePairwiseMatrix(matrix: number[][]): PairwiseAnalysis {
  const n = validatePairwiseMatrix(matrix);
  let vector = Array.from({ length: n }, () => 1 / n);
  let iterations = 0;

  for (; iterations < MAX_POWER_ITERATIONS; iterations += 1) {
    const product = matrix.map((row) => row.reduce((sum, value, j) => sum + value * vector[j], 0));
    const next = normalize(product);
    const delta = next.reduce((largest, value, i) => Math.max(largest, Math.abs(value - vector[i])), 0);
    vector = next;
    if (delta <= CONVERGENCE_TOLERANCE) break;
  }

  if (iterations === MAX_POWER_ITERATIONS) {
    throw new AHPValidationError("Расчёт главного собственного вектора не сошёлся.");
  }

  const product = matrix.map((row) => row.reduce((sum, value, j) => sum + value * vector[j], 0));
  const lambdaMax = product.reduce((sum, value, i) => sum + value / vector[i], 0) / n;
  const ci = n > 1 ? Math.max(0, (lambdaMax - n) / (n - 1)) : null;
  const ri = RANDOM_INDEX[n];
  const cr = n < 3 ? null : ri === undefined ? null : (ci as number) / ri;
  const crStatus: PairwiseAnalysis["crStatus"] = n < 3 ? "not_applicable" : ri === undefined ? "ri_unavailable" : "available";

  return {
    weights: normalize(vector),
    lambdaMax,
    ci,
    cr,
    crStatus,
    consistencyWarning: cr !== null && cr > CONSISTENCY_WARNING_THRESHOLD,
    iterations: iterations + 1,
  };
}

/** Equal-weight AIP: arithmetic mean of already-normalized expert vectors. */
export function aggregateAIP(vectors: number[][]): number[] {
  if (vectors.length === 0) {
    throw new AHPValidationError("Для AIP нужен хотя бы один завершённый эксперт.");
  }
  const width = vectors[0]?.length ?? 0;
  if (width === 0 || vectors.some((vector) => vector.length !== width)) {
    throw new AHPValidationError("Векторы экспертов должны иметь одинаковую ненулевую длину.");
  }

  for (const vector of vectors) {
    if (vector.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new AHPValidationError("Компоненты вектора должны быть конечными неотрицательными числами.");
    }
    const total = vector.reduce((sum, value) => sum + value, 0);
    if (Math.abs(total - 1) > 1e-8) {
      throw new AHPValidationError("Каждый экспертный вектор перед AIP должен быть нормирован к сумме 1.");
    }
  }

  const mean = Array.from({ length: width }, (_, index) =>
    vectors.reduce((sum, vector) => sum + vector[index], 0) / vectors.length,
  );
  return normalize(mean);
}

export function ratingToValue(rating: number): number {
  if (!Number.isInteger(rating) || rating < 1 || rating > 7) {
    throw new AHPValidationError("Оценка должна быть целым числом от 1 до 7.");
  }
  return (rating - 1) / 6;
}

export function weightedRatingScore(weights: number[], ratings: number[]): number {
  if (weights.length === 0 || weights.length !== ratings.length) {
    throw new AHPValidationError("Нужна одна оценка от 1 до 7 для каждого веса критерия.");
  }
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  if (weights.some((value) => !Number.isFinite(value) || value < 0) || Math.abs(weightTotal - 1) > 1e-8) {
    throw new AHPValidationError("Веса критериев должны быть неотрицательными и суммироваться к 1.");
  }
  return ratings.reduce((score, rating, index) => score + weights[index] * ratingToValue(rating), 0);
}

function averageRanksDescending(values: number[]): number[] {
  const sorted = values.map((value, index) => ({ value, index })).sort((a, b) => b.value - a.value);
  const ranks = Array<number>(values.length);
  let start = 0;
  while (start < sorted.length) {
    let end = start + 1;
    while (end < sorted.length && Math.abs(sorted[end].value - sorted[start].value) <= 1e-12) end += 1;
    const averageRank = ((start + 1) + end) / 2;
    for (let i = start; i < end; i += 1) ranks[sorted[i].index] = averageRank;
    start = end;
  }
  return ranks;
}

/** Kendall's W for expert rank vectors; returns null when it is not defined. */
export function kendallsW(rankings: number[][]): number | null {
  const m = rankings.length;
  const n = rankings[0]?.length ?? 0;
  if (m < 2 || n < 2) return null;
  if (rankings.some((ranking) => ranking.length !== n || ranking.some((rank) => !Number.isFinite(rank) || rank <= 0))) {
    throw new AHPValidationError("Ранжировки экспертов должны иметь одинаковую длину и положительные ранги.");
  }

  const rankSums = Array.from({ length: n }, (_, item) =>
    rankings.reduce((sum, ranking) => sum + ranking[item], 0),
  );
  const meanRankSum = (m * (n + 1)) / 2;
  const s = rankSums.reduce((sum, rankSum) => sum + (rankSum - meanRankSum) ** 2, 0);

  let tieCorrection = 0;
  for (const ranking of rankings) {
    const counts = new Map<number, number>();
    for (const rank of ranking) counts.set(rank, (counts.get(rank) ?? 0) + 1);
    for (const size of counts.values()) {
      if (size > 1) tieCorrection += size ** 3 - size;
    }
  }

  const denominator = m * m * (n ** 3 - n) - m * tieCorrection;
  if (denominator <= 0) return null;
  return Math.min(1, Math.max(0, (12 * s) / denominator));
}

export function ranksFromScores(scores: number[]): number[] {
  if (scores.length === 0 || scores.some((score) => !Number.isFinite(score))) {
    throw new AHPValidationError("Для ранжирования нужны конечные оценки.");
  }
  return averageRanksDescending(scores);
}

export interface CalculationNode {
  id: string;
  parent_id: string | null;
  node_type: string;
  position: number;
  title: string;
  alternative_id?: string | null;
}

export type ComparisonKind = "criteria" | "subcriteria" | "alternatives";

export interface ConsistencyDiagnostic {
  kind: ComparisonKind;
  parentId: string;
  parentTitle: string;
  size: number;
  cr: number | null;
  crStatus: PairwiseAnalysis["crStatus"];
  consistencyWarning: boolean;
  /** The comparison that disagrees most with the weights derived from the whole matrix. */
  worstPair: { key: string; first: string; second: string } | null;
}

export interface IndividualHierarchyResult {
  criterionWeights: Array<{ id: string; title: string; weight: number }>;
  alternatives: Array<{ id: string; title: string; score: number; rank: number }>;
  comparisonMatrices: Array<{
    kind?: ComparisonKind;
    parentId: string;
    parentTitle: string;
    elementIds: string[];
    elementTitles: string[];
    weights: number[];
    lambdaMax: number;
    ci: number | null;
    cr: number | null;
    crStatus: PairwiseAnalysis["crStatus"];
    consistencyWarning: boolean;
  }>;
}

/** CR of every comparison matrix that is already fully answered, for a draft or a submitted questionnaire. */
export function consistencyReport(
  nodes: CalculationNode[],
  method: "pairwise" | "rating_1_7",
  responses: Record<string, number>,
): ConsistencyDiagnostic[] {
  const childrenOf = (parentId: string, type: string) => nodes.filter((node) => node.parent_id === parentId && node.node_type === type).sort((a, b) => a.position - b.position);
  const goal = nodes.find((node) => node.node_type === "goal" && node.parent_id === null);
  if (!goal) return [];
  const report: ConsistencyDiagnostic[] = [];

  const inspect = (kind: ComparisonKind, parent: CalculationNode, elements: CalculationNode[]) => {
    // One or two elements cannot be inconsistent.
    if (elements.length < 3) return;
    const matrix = elements.map(() => elements.map(() => 1));
    const keyOf = (i: number, j: number) => `pairwise:${parent.id}:${elements[i].id}:${elements[j].id}`;
    for (let i = 0; i < elements.length; i += 1) for (let j = i + 1; j < elements.length; j += 1) {
      const value = responses[keyOf(i, j)];
      if (!Number.isFinite(value) || value <= 0) return;
      matrix[i][j] = value;
      matrix[j][i] = 1 / value;
    }
    const result = analyzePairwiseMatrix(matrix);
    let worstPair: ConsistencyDiagnostic["worstPair"] = null;
    if (result.consistencyWarning) {
      let worst = 0;
      for (let i = 0; i < elements.length; i += 1) for (let j = i + 1; j < elements.length; j += 1) {
        const distance = Math.abs(Math.log((matrix[i][j] * result.weights[j]) / result.weights[i]));
        if (distance > worst) { worst = distance; worstPair = { key: keyOf(i, j), first: elements[i].title, second: elements[j].title }; }
      }
    }
    report.push({ kind, parentId: parent.id, parentTitle: parent.title, size: elements.length, cr: result.cr, crStatus: result.crStatus, consistencyWarning: result.consistencyWarning, worstPair });
  };

  const criteria = childrenOf(goal.id, "criterion");
  inspect("criteria", goal, criteria);
  for (const criterion of criteria) {
    const subcriteria = childrenOf(criterion.id, "subcriterion");
    inspect("subcriteria", criterion, subcriteria);
    if (method === "pairwise") {
      for (const leaf of subcriteria.length ? subcriteria : [criterion]) inspect("alternatives", leaf, childrenOf(leaf.id, "alternative"));
    }
  }
  return report;
}

export interface HierarchyLeaf {
  id: string;
  title: string;
  criterionId: string;
  /** Weight inside its criterion; 1 when the criterion has no subcriteria. */
  localWeight: number;
  /** Local priority or rating value of every alternative on this leaf, keyed by alternative id. */
  scores: Record<string, number>;
}

/** Calculates one complete expert questionnaire against a fixed hierarchy version. */
export function calculateHierarchyPriority(
  nodes: CalculationNode[],
  method: "pairwise" | "rating_1_7",
  responses: Record<string, number>,
): IndividualHierarchyResult {
  return evaluateHierarchy(nodes, method, responses).result;
}

/** The result together with the intermediate weights and local scores (used by the sensitivity analysis). */
export function evaluateHierarchy(
  nodes: CalculationNode[],
  method: "pairwise" | "rating_1_7",
  responses: Record<string, number>,
): { result: IndividualHierarchyResult; criteria: Array<{ id: string; title: string; weight: number }>; leaves: HierarchyLeaf[] } {
  const childrenOf = (parentId: string) => nodes.filter((node) => node.parent_id === parentId).sort((a, b) => a.position - b.position);
  const goal = nodes.find((node) => node.node_type === "goal" && node.parent_id === null);
  if (!goal) throw new AHPValidationError("В версии исследования не задана цель.");
  const criteria = childrenOf(goal.id).filter((node) => node.node_type === "criterion");
  if (!criteria.length) throw new AHPValidationError("В версии исследования нет критериев.");
  const matrices: IndividualHierarchyResult["comparisonMatrices"] = [];

  const localPriorities = (kind: ComparisonKind, parent: CalculationNode, elements: CalculationNode[]): number[] => {
    if (elements.length === 1) return [1];
    const matrix = Array.from({ length: elements.length }, (_, i) =>
      Array.from({ length: elements.length }, (_, j): number => i === j ? 1 : 0),
    );
    for (let i = 0; i < elements.length; i += 1) for (let j = i + 1; j < elements.length; j += 1) {
      const key = `pairwise:${parent.id}:${elements[i].id}:${elements[j].id}`;
      const value = responses[key];
      if (!Number.isFinite(value) || value <= 0) throw new AHPValidationError(`Отсутствует попарное сравнение «${elements[i].title} / ${elements[j].title}».`);
      matrix[i][j] = value;
      matrix[j][i] = 1 / value;
    }
    const result = analyzePairwiseMatrix(matrix);
    matrices.push({
      kind,
      parentId: parent.id,
      parentTitle: parent.title,
      elementIds: elements.map((item) => item.id),
      elementTitles: elements.map((item) => item.title),
      weights: result.weights,
      lambdaMax: result.lambdaMax,
      ci: result.ci,
      cr: result.cr,
      crStatus: result.crStatus,
      consistencyWarning: result.consistencyWarning,
    });
    return result.weights;
  };

  const topWeights = localPriorities("criteria", goal, criteria);
  const leaves: Array<{ node: CalculationNode; weight: number; criterionId: string; localWeight: number }> = [];
  criteria.forEach((criterion, index) => {
    const subcriteria = childrenOf(criterion.id).filter((node) => node.node_type === "subcriterion");
    if (!subcriteria.length) leaves.push({ node: criterion, weight: topWeights[index], criterionId: criterion.id, localWeight: 1 });
    else {
      const local = localPriorities("subcriteria", criterion, subcriteria);
      subcriteria.forEach((subcriterion, subIndex) => leaves.push({ node: subcriterion, weight: topWeights[index] * local[subIndex], criterionId: criterion.id, localWeight: local[subIndex] }));
    }
  });

  const alternativeInfo = new Map<string, { id: string; title: string }>();
  const scores = new Map<string, number>();
  const leafDetails: HierarchyLeaf[] = [];
  for (const { node: leaf, weight, criterionId, localWeight } of leaves) {
    const leafScores: Record<string, number> = {};
    leafDetails.push({ id: leaf.id, title: leaf.title, criterionId, localWeight, scores: leafScores });
    const alternatives = childrenOf(leaf.id).filter((node) => node.node_type === "alternative");
    if (alternatives.length < 2) throw new AHPValidationError(`Для критерия «${leaf.title}» нужно не менее двух альтернатив.`);
    for (const alternative of alternatives) {
      const id = alternative.alternative_id ?? alternative.title;
      alternativeInfo.set(id, { id, title: alternative.title });
      scores.set(id, scores.get(id) ?? 0);
    }
    if (method === "pairwise") {
      const local = localPriorities("alternatives", leaf, alternatives);
      alternatives.forEach((alternative, index) => {
        const id = alternative.alternative_id ?? alternative.title;
        leafScores[id] = local[index];
        scores.set(id, (scores.get(id) ?? 0) + weight * local[index]);
      });
    } else {
      alternatives.forEach((alternative) => {
        const key = `rating:${leaf.id}:${alternative.id}`;
        const rating = responses[key];
        if (!Number.isInteger(rating)) throw new AHPValidationError(`Отсутствует оценка объекта «${alternative.title}» по критерию «${leaf.title}».`);
        const id = alternative.alternative_id ?? alternative.title;
        leafScores[id] = ratingToValue(rating);
        scores.set(id, (scores.get(id) ?? 0) + weight * ratingToValue(rating));
      });
    }
  }

  const entries = [...alternativeInfo.values()];
  const values = entries.map((item) => scores.get(item.id) ?? 0);
  const ranks = ranksFromScores(values);
  return {
    result: {
      criterionWeights: leaves.map(({ node, weight }) => ({ id: node.id, title: node.title, weight })),
      alternatives: entries.map((item, index) => ({ ...item, score: values[index], rank: ranks[index] })),
      comparisonMatrices: matrices,
    },
    criteria: criteria.map((criterion, index) => ({ id: criterion.id, title: criterion.title, weight: topWeights[index] })),
    leaves: leafDetails,
  };
}

export function summarizeIndividualResults(results: IndividualHierarchyResult[]): {
  aggregation: "AIP";
  expertCount: number;
  criterionWeights: Array<{ id: string; title: string; weight: number }>;
  alternatives: Array<{ id: string; title: string; score: number; rank: number; mean: number; median: number; min: number; max: number; standardDeviation: number; firstPlaceCount: number }>;
  kendallW: number | null;
} {
  if (!results.length) throw new AHPValidationError("Нет завершённых анкет для группового расчёта.");
  const criterionIds = results[0].criterionWeights.map((item) => item.id);
  const alternativeIds = results[0].alternatives.map((item) => item.id);
  if (results.some((result) => result.criterionWeights.map((item) => item.id).join("|") !== criterionIds.join("|") || result.alternatives.map((item) => item.id).sort().join("|") !== [...alternativeIds].sort().join("|"))) {
    throw new AHPValidationError("Результаты экспертов принадлежат разным структурам исследования.");
  }
  const criterionWeights = results[0].criterionWeights.map((item, index) => ({
    id: item.id,
    title: item.title,
    weight: results.reduce((sum, result) => sum + result.criterionWeights[index].weight, 0) / results.length,
  }));
  const first = results[0].alternatives;
  const rows = first.map((alternative) => {
    const scores = results.map((result) => result.alternatives.find((item) => item.id === alternative.id)!.score);
    const sorted = [...scores].sort((a, b) => a - b);
    const mean = scores.reduce((sum, value) => sum + value, 0) / scores.length;
    const variance = scores.reduce((sum, value) => sum + (value - mean) ** 2, 0) / scores.length;
    const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    // Every object sharing an expert's highest score is in first place (a tie gives the average rank, e.g. 1.5).
    const firstPlaceCount = results.filter((result) => {
      const best = Math.max(...result.alternatives.map((item) => item.score));
      return best - result.alternatives.find((item) => item.id === alternative.id)!.score <= 1e-12;
    }).length;
    return { id: alternative.id, title: alternative.title, mean, median, min: sorted[0], max: sorted.at(-1)!, standardDeviation: Math.sqrt(variance), firstPlaceCount };
  });
  const ranks = ranksFromScores(rows.map((item) => item.mean));
  return {
    aggregation: "AIP",
    expertCount: results.length,
    criterionWeights,
    alternatives: rows.map((item, index) => ({ ...item, score: item.mean, rank: ranks[index] })),
    kendallW: kendallsW(results.map((result) => {
      const byId = new Map(result.alternatives.map((item) => [item.id, item.rank]));
      return alternativeIds.map((id) => byId.get(id)!);
    })),
  };
}

