async function api(path, method = 'GET', body = {}) {
  const response = await fetch('/api/' + path, method === 'GET' ? {} : {
    method, headers: {'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && location.pathname.startsWith('/pages/')) location.replace('/?login');
    throw new Error(data.error || 'Ошибка запроса');
  }
  return data;
}
