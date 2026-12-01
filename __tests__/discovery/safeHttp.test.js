const { EventEmitter } = require('node:events');
const { publicIp, publicUrl, safeGet } = require('../../discovery/safeHttp');
test.each(['127.0.0.1', '10.0.1.1', '0.0.0.0', '169.254.169.254', '172.18.0.1', '192.168.1.1', '100.64.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1', '2002:7f00:1::'])('refuses private, special and tunneling IP: %s', ip => expect(publicIp(ip)).toBeFalsy());
test.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('accepts public routable IP: %s', ip => expect(publicIp(ip)).toBe(true));
test.each(['http://company.example', 'https://127.0.0.1', 'https://2130706433', 'https://[::1]', 'https://user:pass@company.example', 'https://company.example:444', 'file:///etc/passwd', 'https://backend.internal'])('refuses unsafe URL %s', url => expect(publicUrl(url)).toBeNull());
test('requires a fixed allowed hostname before DNS or network access', async () => {
  const lookup = jest.fn(), request = jest.fn();
  await expect(safeGet('https://attacker.example', { allowedHosts: ['company.example'], lookup, request })).rejects.toThrow('source_host_not_allowed');
  expect(lookup).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
});
test('mixed public/private DNS answer is blocked before connection', async () => {
  const request = jest.fn();
  await expect(safeGet('https://company.example', { allowedHosts: ['company.example'], lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }], request })).rejects.toThrow('source_private_address');
  expect(request).not.toHaveBeenCalled();
});
function transport({ status = 200, body = '{}', maxBytes } = {}) {
  const response = new EventEmitter(); response.statusCode = status; response.headers = { 'content-type': 'application/json' };
  response.resume = jest.fn(); response.destroy = jest.fn();
  const req = new EventEmitter(); req.destroy = jest.fn();
  req.end = () => queueMicrotask(() => { response.emit('data', Buffer.from(body)); response.emit('end'); });
  const request = jest.fn((_url, options, callback) => { queueMicrotask(() => callback(response)); return req; });
  return { allowedHosts: ['company.example'], lookup: async () => [{ address: '8.8.8.8', family: 4 }], request, maxBytes, response, req };
}
test('pins checked IP in actual transport, never resolving hostname a second time', async () => {
  const h = transport();
  expect(await safeGet('https://company.example', h)).toMatchObject({ status: 200, body: '{}' });
  const options = h.request.mock.calls[0][1];
  const callback = jest.fn(); options.lookup('company.example', {}, callback);
  expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4);
});
test('does not follow a redirect to another host or the metadata service', async () => {
  const h = transport({ status: 302 });
  await expect(safeGet('https://company.example', h)).rejects.toThrow('source_redirect_rejected');
  expect(h.request).toHaveBeenCalledTimes(1);
});
test('enforces response size even without Content-Length', async () => {
  const h = transport({ body: 'x'.repeat(100), maxBytes: 10 });
  await expect(safeGet('https://company.example', h)).rejects.toThrow('source_too_large');
  expect(h.req.destroy).toHaveBeenCalled();
});
