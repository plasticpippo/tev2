// Auto-numbering for bar tabs. When a client creates a tab without a name
// (touch users should never be forced to type), the server generates the next
// free "Tab N" so the UNIQUE name constraint can't collide.

export async function generateNextTabName(tx: any): Promise<string> {
  const existing: { name: string }[] = await tx.tab.findMany({
    select: { name: true },
  });
  const used = new Set(existing.map(t => t.name.trim().toLowerCase()));
  let n = existing.length + 1;
  while (used.has(`tab ${n}`)) n++;
  return `Tab ${n}`;
}
