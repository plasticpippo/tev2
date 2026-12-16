// Daily-closing summaries key their per-till totals as 'till_<id>_<name>'
// (backend generateTillKey), with spaces replaced by underscores; some rows
// carry a 'Till ' display prefix. Recover the till's display name.
export function tillLabelFromKey(key: string): string {
  const match = /^(?:Till )?till_[^_]+_(.*)$/.exec(key);
  return match ? match[1].replace(/_/g, ' ') : key;
}
