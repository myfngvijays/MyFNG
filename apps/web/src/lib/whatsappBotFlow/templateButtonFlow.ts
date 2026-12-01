import type { BotFlowEdge, BotFlowGraph, BotFlowNode } from './validation';

export function getNodeType(node: BotFlowNode): string {
  return String(node.data?.nodeType || node.type || 'message');
}

export function outgoingEdges(graph: BotFlowGraph, nodeId: string): BotFlowEdge[] {
  return graph.edges.filter((edge) => edge.source === nodeId);
}

export function edgeMatchesReply(label: string, message: string) {
  const wanted = label.trim().toLowerCase();
  const got = message.trim().toLowerCase();
  if (!wanted || !got) return false;
  return got === wanted || got === wanted.slice(0, 20);
}

export function edgeMatchesButtonTap(edge: BotFlowEdge, message: string) {
  return [edge.label, edge.sourceHandle].some((raw) => edgeMatchesReply(String(raw || ''), message));
}

export function branchAfterTemplateOrButtons(graph: BotFlowGraph, nodeId: string, message: string) {
  return outgoingEdges(graph, nodeId).find((edge) => edgeMatchesButtonTap(edge, message))?.target || null;
}

/** First block after the trigger. */
export function startNodeOf(graph: BotFlowGraph): BotFlowNode | null {
  const trigger = graph.nodes.find((node) => getNodeType(node) === 'trigger');
  const startId = trigger ? outgoingEdges(graph, trigger.id)[0]?.target : null;
  return (startId && graph.nodes.find((node) => node.id === startId)) || null;
}

/** Where this workflow goes when `button` is tapped on one of `templateNames`; null when it is not about them. */
export function templateButtonBranch(
  graph: BotFlowGraph,
  templateNames: Set<string>,
  button: string,
): string | null {
  const start = startNodeOf(graph);
  if (!start || getNodeType(start) !== 'template') return null;
  const name = String(start.data?.templateName || '').trim().toLowerCase();
  if (!name || !templateNames.has(name)) return null;
  return branchAfterTemplateOrButtons(graph, start.id, button);
}

/** A mapped workflow can run for this tap unless it starts with a template / buttons that lack this button. */
export function canStartFromButton(graph: BotFlowGraph, button: string): boolean {
  const start = startNodeOf(graph);
  if (!start) return false;
  if (!['template', 'buttons'].includes(getNodeType(start))) return true;
  return Boolean(branchAfterTemplateOrButtons(graph, start.id, button));
}

const LEAD_NODES = new Set(['update_lead', 'apply_tags', 'assign_telecaller', 'handoff']);

/** Does the path after this button work on the CRM lead? ("Not interested" usually does not.) */
export function branchTouchesLead(graph: BotFlowGraph, button: string): boolean {
  const start = startNodeOf(graph);
  if (!start) return false;
  const queue = [
    ['template', 'buttons'].includes(getNodeType(start))
      ? branchAfterTemplateOrButtons(graph, start.id, button)
      : start.id,
  ];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const node = graph.nodes.find((item) => item.id === id);
    if (node && LEAD_NODES.has(getNodeType(node))) return true;
    queue.push(...outgoingEdges(graph, id).map((edge) => edge.target));
  }
  return false;
}
