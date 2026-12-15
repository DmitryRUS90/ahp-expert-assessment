import { type D1Statement, type Env } from "./env";
import { writeGuard } from "./db";

export interface HierarchyNode { id: string; parent_id: string | null; node_type: string; position: number; title: string; alternative_id?: string | null }
export interface EvaluationQuestion { key: string; type: "rating" | "pairwise"; groupTitle: string; itemId?: string; itemTitle?: string; itemImageUrl?: string; firstTitle?: string; secondTitle?: string; firstImageUrl?: string; secondImageUrl?: string; comparisonKind?: "criteria" | "alternatives" }

export function evaluationQuestions(nodes: HierarchyNode[], method: string, researchId = "", presentation = "text"): EvaluationQuestion[] {
  const imageUrl = (node: HierarchyNode) => presentation === "image" && node.alternative_id ? `/api/researches/${researchId}/alternatives/${node.alternative_id}/image` : undefined;
  const childrenOf = (parentId: string) => nodes.filter((node) => node.parent_id === parentId).sort((a, b) => a.position - b.position);
  const goal = nodes.find((node) => node.node_type === "goal" && node.parent_id === null);
  if (!goal) return [];
  const topCriteria = childrenOf(goal.id).filter((node) => node.node_type === "criterion");
  const questions: EvaluationQuestion[] = [];
  const compareGroup = (parent: HierarchyNode, items: HierarchyNode[], comparisonKind: "criteria" | "alternatives") => {
    const groupTitle = comparisonKind === "criteria"
      ? parent.node_type === "goal" ? "Критерии верхнего уровня" : `Подкритерии критерия «${parent.title}»`
      : `Альтернативы по критерию «${parent.title}»`;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      questions.push({ key: `pairwise:${parent.id}:${items[i].id}:${items[j].id}`, type: "pairwise", groupTitle, firstTitle: items[i].title, secondTitle: items[j].title, firstImageUrl: imageUrl(items[i]), secondImageUrl: imageUrl(items[j]), comparisonKind });
    }
  };
  compareGroup(goal, topCriteria, "criteria");
  for (const criterion of topCriteria) {
    const subcriteria = childrenOf(criterion.id).filter((node) => node.node_type === "subcriterion");
    const leaves = subcriteria.length ? subcriteria : [criterion];
    if (subcriteria.length) compareGroup(criterion, subcriteria, "criteria");
    for (const leaf of leaves) {
      const alternatives = childrenOf(leaf.id).filter((node) => node.node_type === "alternative");
      if (method === "rating_1_7") {
        for (const alternative of alternatives) questions.push({ key: `rating:${leaf.id}:${alternative.id}`, type: "rating", groupTitle: leaf.title, itemId: alternative.alternative_id ?? alternative.id, itemTitle: alternative.title, itemImageUrl: imageUrl(alternative) });
      } else compareGroup(leaf, alternatives, "alternatives");
    }
  }
  return questions;
}

export function evaluationWindow(assignment: Record<string, unknown>, now = Date.now()): { status: "scheduled" | "open" | "closed"; deadline: string | null } {
  const openValue = assignment.opens_at ? Date.parse(String(assignment.opens_at)) : null;
  const deadlines = [assignment.deadline_at, assignment.closes_at].filter(Boolean).map((value) => Date.parse(String(value)));
  const deadlineMs = deadlines.length ? Math.min(...deadlines) : null;
  const status = assignment.research_status === "archived" || assignment.research_status === "closed" || (deadlineMs !== null && now >= deadlineMs)
    ? "closed"
    : (openValue !== null && now < openValue) || assignment.research_status === "draft" ? "scheduled" : "open";
  return { status, deadline: deadlineMs === null ? null : new Date(deadlineMs).toISOString() };
}

// The questionnaire is still writable and nobody has changed it since the caller last read it.
export function questionnaireGuard(env: Env, sessionId: string, revision: number, now: string): D1Statement {
  return writeGuard(env, `SELECT 1 FROM evaluation_sessions s JOIN expert_assignments a ON a.id = s.assignment_id JOIN researches r ON r.id = a.research_id
    WHERE s.id = ? AND s.revision = ? AND s.status IN ('not_started','draft','reopened') AND a.status IN ('invited','active')
    AND r.status IN ('active','scheduled') AND (a.deadline_at IS NULL OR a.deadline_at > ?) AND (r.closes_at IS NULL OR r.closes_at > ?)`, sessionId, revision, now, now);
}

// 2 500 questions (the activation limit) with three UUIDs per key come to about 360 KB.
export const MAX_ANSWERS_BYTES = 512 * 1024;

export const REVISION_CONFLICT = "Анкета изменилась в другой вкладке или на другом устройстве либо уже закрыта. Показаны сохранённые ответы: проверьте их и повторите изменение.";
