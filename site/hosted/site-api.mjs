// Only random stream leases leave the viewer through this interface.
export function siteCall(action, {group, lease}, signal) {
  if (!['acquire', 'renew', 'release'].includes(action)) throw Error('Local viewer operation');
  return fetch('/app/' + action, {
    method: 'POST', headers: {'Content-Type':'application/json','X-Perch':'1'},
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', keepalive: action === 'release',
    body: JSON.stringify({group, lease}), signal,
  });
}
