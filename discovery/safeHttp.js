const https = require('node:https');
const dns = require('node:dns').promises;
const { isIP, BlockList } = require('node:net');
const denied = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) denied.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['2001:db8::',32],['2001::',32],['2002::',16]]) denied.addSubnet(ip, bits, 'ipv6');
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6');
function publicIp(address) {
  const type = isIP(address);
  return type === 4 ? !denied.check(address, 'ipv4')
    : type === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6');
}
function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(url.hostname)
      || !url.hostname.includes('.') || /\.(local|internal|localhost|test)$/.test(url.hostname)
      || url.hostname.startsWith('[')) return null;
    url.hash = ''; return url;
  } catch { return null; }
}
async function safeGet(value, { allowedHosts, signal, headers = {}, maxBytes = 262144, timeoutMs = 4500,
  lookup = dns.lookup.bind(dns), request = https.request } = {}) {
  const url = publicUrl(value);
  if (!url || !allowedHosts?.includes(url.hostname)) throw new Error('source_host_not_allowed');
  if (signal?.aborted) throw new Error('source_aborted');
  let timer;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true, verbatim: true }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('source_dns_timeout')), 1000); }),
  ]).finally(() => clearTimeout(timer));
  if (!addresses.length || addresses.some(a => !publicIp(a.address))) throw new Error('source_private_address');
  if (signal?.aborted) throw new Error('source_aborted');
  // Pin checked DNS to the actual connection. No proxy env, redirects or rebinding.
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error, value) => { if (!done) { done = true; clearTimeout(deadline); error ? reject(error) : resolve(value); } };
    const req = request(url, {
      method: 'GET', signal, headers: { 'User-Agent': 'HelpfliDiscoveryBot/1.0', Accept: 'application/json,text/html,text/plain', ...headers },
      lookup: (_host, options, callback) => {
        const pinned = addresses[0];
        if (options?.all) callback(null, [pinned]); else callback(null, pinned.address, pinned.family);
      },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return finish(new Error('source_redirect_rejected')); }
      if (Number(res.headers['content-length'] || 0) > maxBytes) { res.destroy(); return finish(new Error('source_too_large')); }
      let size = 0; const chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); req.destroy(); finish(new Error('source_too_large')); }
        else chunks.push(chunk);
      });
      res.on('error', () => finish(new Error('source_response_error')));
      res.on('end', () => finish(null, { status: res.statusCode, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).toString('utf8') }));
    });
    const deadline = setTimeout(() => { req.destroy(); finish(new Error('source_timeout')); }, timeoutMs);
    req.on('error', () => finish(new Error('source_request_failed'))); req.end();
  });
}
module.exports = { publicIp, publicUrl, safeGet };
