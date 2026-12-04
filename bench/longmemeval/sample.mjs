// Stratified, seeded sample: the same --n/--seed always picks the same questions,
// and each question_type keeps its share of the full 500 (so a 50-question pilot is comparable).

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** @template {{question_id: string, question_type: string}} Q @param {Q[]} all @param {number} n @param {number} seed @returns {Q[]} */
export function sample(all, n, seed) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`--n must be a positive integer: ${n}`);
  if (n >= all.length) return all;
  const rand = rng(seed);
  const groups = new Map();
  for (const q of all) {
    const k = `${q.question_type}${q.question_id.endsWith('_abs') ? '/abs' : ''}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(q);
  }
  const picked = [];
  // largest-remainder allocation so the per-group counts sum to exactly n
  const quotas = [...groups].map(([k, qs]) => ({ k, qs, exact: (qs.length * n) / all.length }));
  for (const g of quotas) g.take = Math.floor(g.exact);
  let left = n - quotas.reduce((s, g) => s + g.take, 0);
  for (const g of [...quotas].sort((a, b) => (b.exact % 1) - (a.exact % 1))) if (left-- > 0) g.take++;
  for (const g of quotas) {
    const qs = [...g.qs];
    for (let i = qs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [qs[i], qs[j]] = [qs[j], qs[i]];
    }
    picked.push(...qs.slice(0, g.take));
  }
  return picked;
}
