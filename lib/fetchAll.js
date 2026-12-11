// Supabase sends at most 1,000 rows per request, and quietly drops the rest.
// fetchAll asks for the rows 1,000 at a time until it has them all.
// makeQuery must return a fresh query with a fixed order (so pages don't overlap).
const PAGE = 1000;

export async function fetchAll(makeQuery, max = 200000) {
  const rows = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await makeQuery().range(from, from + PAGE - 1);
    if (error) return { data: null, error };
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return { data: rows, error: null };
}
