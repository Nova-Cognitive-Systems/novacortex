/** Derive ticket id from a loop branch name or PR title. */
export function ticketIdFromBranch(branch) {
  if (!branch) return null;
  const m = branch.match(/loop\/((?:P\d+(?:\.\d+)?|K\.\d+))(?:[-/]|$)/i);
  return m ? m[1] : null;
}

export function ticketIdFromTitle(title) {
  if (!title) return null;
  const m = title.match(/^((?:P\d+(?:\.\d+)?|K\.\d+)):/i);
  return m ? m[1] : null;
}