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

