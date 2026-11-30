export async function api(route, body) {
  const res = await fetch(
    '/api/' + route,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}
export const base = (path) => (path || '').split('/').filter(Boolean).at(-1) || '';
