// Mathematical control cases from section 12.1 of the specification.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AHPValidationError, aggregateAIP, analyzePairwiseMatrix, calculateHierarchyPriority, consistencyReport,
  kendallsW, ratingToValue, summarizeIndividualResults, type CalculationNode,
} from "../src/ahp.ts";

const close = (actual: number, expected: number, tolerance = 1e-9, message = "") =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message} expected ${expected}, got ${actual}`);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** goal → criteria (optionally with subcriteria) → the same alternatives under every leaf. */
export function hierarchy(criteria: Array<string | [string, string[]]>, alternatives: string[]): CalculationNode[] {
  const nodes: CalculationNode[] = [{ id: "goal", parent_id: null, node_type: "goal", position: 0, title: "Цель" }];
  const leaf = (id: string) => alternatives.forEach((title, position) =>
    nodes.push({ id: `${id}/${title}`, parent_id: id, node_type: "alternative", position, title, alternative_id: title }));
  criteria.forEach((criterion, position) => {
    const [title, subcriteria] = typeof criterion === "string" ? [criterion, []] : criterion;
    nodes.push({ id: title, parent_id: "goal", node_type: "criterion", position, title });
    subcriteria.forEach((sub, index) => { nodes.push({ id: sub, parent_id: title, node_type: "subcriterion", position: index, title: sub }); leaf(sub); });
    if (!subcriteria.length) leaf(title);
  });
  return nodes;
}

test("12.1.1: 1×1 and 2×2 matrices are normalised and report no CR", () => {
  const one = analyzePairwiseMatrix([[1]]);
  assert.deepEqual(one.weights, [1]);
  assert.equal(one.cr, null);
  const two = analyzePairwiseMatrix([[1, 4], [1 / 4, 1]]);
  close(two.weights[0], 0.8); close(two.weights[1], 0.2);
  assert.equal(two.crStatus, "not_applicable");
  assert.equal(two.consistencyWarning, false);
});

test("12.1.2: a consistent 3×3 matrix gives the exact proportions and CR ≈ 0", () => {
  const result = analyzePairwiseMatrix([[1, 2, 4], [1 / 2, 1, 2], [1 / 4, 1 / 2, 1]]);
  [4 / 7, 2 / 7, 1 / 7].forEach((expected, i) => close(result.weights[i], expected));
  close(result.cr!, 0);
});

test("12.1.3: an inconsistent matrix warns, names the problem pair and still produces a result", () => {
  const nodes = hierarchy(["A", "B", "C"], ["X", "Y"]);
  const responses = { "pairwise:goal:A:B": 2, "pairwise:goal:A:C": 1 / 9, "pairwise:goal:B:C": 2,
    "rating:A:A/X": 7, "rating:A:A/Y": 1, "rating:B:B/X": 4, "rating:B:B/Y": 4, "rating:C:C/X": 1, "rating:C:C/Y": 7 };
  const [matrix] = consistencyReport(nodes, "rating_1_7", responses);
  assert.ok(matrix.cr! > 0.1 && matrix.consistencyWarning);
  assert.ok(matrix.worstPair && matrix.worstPair.key in responses);
  const result = calculateHierarchyPriority(nodes, "rating_1_7", responses);
  assert.equal(result.alternatives.length, 2);
});

test("12.1.4: swapping the two sides of a comparison gives reciprocal relations", () => {
  const forward = analyzePairwiseMatrix([[1, 3, 5], [1 / 3, 1, 2], [1 / 5, 1 / 2, 1]]);
  const swapped = analyzePairwiseMatrix([[1, 1 / 3, 2], [3, 1, 5], [1 / 2, 1 / 5, 1]]);
  close(swapped.weights[0], forward.weights[1]); close(swapped.weights[1], forward.weights[0]); close(swapped.weights[2], forward.weights[2]);
  close(swapped.cr!, forward.cr!);
});

test("12.1.5: AIP averages criterion weights with equal expert weight", () => {
  const group = aggregateAIP([[0.6, 0.3, 0.1], [0.2, 0.2, 0.6]]);
  [0.4, 0.25, 0.35].forEach((expected, i) => close(group[i], expected));
  close(sum(group), 1);
  assert.throws(() => aggregateAIP([[0.5, 0.4]]), AHPValidationError);
});

test("12.1.6: the group score is the mean of the experts' final scores", () => {
  const nodes = hierarchy(["Price", "Quality"], ["X", "Y"]);
  const expert = (weight: number, price: number, quality: number) => calculateHierarchyPriority(nodes, "pairwise",
    { "pairwise:goal:Price:Quality": weight, "pairwise:Price:Price/X:Price/Y": price, "pairwise:Quality:Quality/X:Quality/Y": quality });
  // Both experts strongly prefer X for different reasons; the group must prefer it as well.
  const summary = summarizeIndividualResults([expert(9, 9, 1 / 9), expert(1 / 9, 1 / 9, 9)]);
  close(summary.alternatives[0].score, 0.82); close(summary.alternatives[1].score, 0.18);
  close(sum(summary.criterionWeights.map((item) => item.weight)), 1);
  assert.equal("cr" in summary, false);
});

test("12.1.7: a two-level hierarchy multiplies weights along the path", () => {
  const nodes = hierarchy([["A", ["A1", "A2"]], "B"], ["X", "Y"]);
  const result = calculateHierarchyPriority(nodes, "pairwise", {
    "pairwise:goal:A:B": 3, "pairwise:A:A1:A2": 4,
    "pairwise:A1:A1/X:A1/Y": 1, "pairwise:A2:A2/X:A2/Y": 9, "pairwise:B:B/X:B/Y": 1 / 3 });
  const weights = Object.fromEntries(result.criterionWeights.map((item) => [item.id, item.weight]));
  close(weights.A1, 0.75 * 0.8); close(weights.A2, 0.75 * 0.2); close(weights.B, 0.25);
  close(result.alternatives[0].score, 0.6 * 0.5 + 0.15 * 0.9 + 0.25 * 0.25);
  close(sum(result.alternatives.map((item) => item.score)), 1);
});

test("12.1.8: ratings 1, 4 and 7 map to 0, 0.5 and 1; incomplete answers are refused", () => {
  assert.deepEqual([1, 4, 7].map(ratingToValue), [0, 0.5, 1]);
  assert.throws(() => ratingToValue(8), AHPValidationError);
  const nodes = hierarchy(["K"], ["X", "Y"]);
  assert.throws(() => calculateHierarchyPriority(nodes, "rating_1_7", { "rating:K:K/X": 7 }), AHPValidationError);
  const result = calculateHierarchyPriority(nodes, "rating_1_7", { "rating:K:K/X": 7, "rating:K:K/Y": 1 });
  assert.deepEqual(result.alternatives.map((item) => [item.score, item.rank]), [[1, 1], [0, 2]]);
});

test("12.1.9: extreme values stay finite and weights still sum to one", () => {
  const n = 22;
  const matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 1 : i < j ? 9 : 1 / 9));
  const result = analyzePairwiseMatrix(matrix);
  assert.ok(result.weights.every((value) => Number.isFinite(value) && value > 0));
  close(sum(result.weights), 1);
  assert.throws(() => analyzePairwiseMatrix([[1, 0], [0, 1]]), AHPValidationError);
  assert.throws(() => analyzePairwiseMatrix([[1, 2], [2, 1]]), AHPValidationError);
});

test("tied first places count for every tied object", () => {
  const nodes = hierarchy(["K"], ["X", "Y", "Z"]);
  const expert = calculateHierarchyPriority(nodes, "rating_1_7", { "rating:K:K/X": 7, "rating:K:K/Y": 7, "rating:K:K/Z": 1 });
  assert.deepEqual(summarizeIndividualResults([expert, expert]).alternatives.map((item) => item.firstPlaceCount), [2, 2, 0]);
});

test("Kendall W is 1 for identical rankings, 0 for opposite ones and undefined for one expert", () => {
  close(kendallsW([[1, 2, 3], [1, 2, 3]])!, 1);
  close(kendallsW([[1, 2, 3], [3, 2, 1]])!, 0);
  assert.equal(kendallsW([[1, 2, 3]]), null);
});
