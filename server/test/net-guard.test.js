// Unit tests for the URL / private-network guard (pure functions, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed, isPrivateHost, isPrivateAddress, normalizeHost, createHostResolver } from '../src/net-guard.js';

const openCfg = { allowLocalNetwork: false, allowedHosts: [], blockedHosts: [] };
const openLan = { allowLocalNetwork: true, allowedHosts: [], blockedHosts: [] };

test('normalizeHost lowercases and strips brackets, zone ids and trailing dots', () => {
  assert.equal(normalizeHost('[::1]'), '::1');
  assert.equal(normalizeHost('Example.COM.'), 'example.com');
  assert.equal(normalizeHost('fe80::1%25eth0'), 'fe80::1');
});

test('private / loopback / link-local literals are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('localhost names and LAN-only TLDs are private hosts', () => {
  for (const h of ['localhost', 'LOCALHOST', 'a.localhost', 'printer.local', 'metadata.internal', '127.0.0.1', '::1']) {
    assert.equal(isPrivateHost(h), true, h);
  }
  assert.equal(isPrivateHost('example.com'), false);
});

test('hostAllowed only permits http/https', () => {
  for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ftp://example.com/', 'data:text/html,hi', 'chrome://settings', 'not a url']) {
    assert.equal(hostAllowed(url, openCfg).ok, false, url);
  }
  assert.equal(hostAllowed('https://example.com/', openCfg).ok, true);
  assert.equal(hostAllowed('http://example.com/', openCfg).ok, true);
});

test('hostAllowed blocks private targets unless allowLocalNetwork=true', () => {
  for (const url of ['http://localhost:8080/', 'http://127.0.0.1/', 'http://[::1]/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://2130706433/', 'http://0x7f000001/', 'http://[::ffff:127.0.0.1]/', 'http://router.local/', 'http://0.0.0.0/']) {
    const v = hostAllowed(url, openCfg);
    assert.equal(v.ok, false, url);
    assert.match(v.reason, /blocked/i);
  }
  assert.equal(hostAllowed('http://192.168.1.1/', openLan).ok, true);
  assert.equal(hostAllowed('http://localhost:8080/', openLan).ok, true);
});

test('blockedHosts and allowedHosts match exact hosts and subdomains', () => {
  const blocked = { ...openLan, blockedHosts: ['ads.example.com', '*.tracker.test'] };
  assert.equal(hostAllowed('https://ads.example.com/x', blocked).ok, false);
  assert.equal(hostAllowed('https://sub.ads.example.com/x', blocked).ok, false);
  assert.equal(hostAllowed('https://tracker.test/x', blocked).ok, false);
  assert.equal(hostAllowed('https://a.tracker.test/x', blocked).ok, false);
  assert.equal(hostAllowed('https://example.com/x', blocked).ok, true);
  assert.equal(hostAllowed('https://notads.example.com/x', blocked).ok, true);

  const only = { ...openLan, allowedHosts: ['example.com'] };
  assert.equal(hostAllowed('https://example.com/', only).ok, true);
  assert.equal(hostAllowed('https://docs.example.com/', only).ok, true);
  assert.equal(hostAllowed('https://evil-example.com/', only).ok, false);
  assert.equal(hostAllowed('https://example.org/', only).ok, false);
});

test('DNS resolver blocks hosts resolving to private addresses, allows public and unresolvable ones', async () => {
  const table = {
    'public.test': [{ address: '93.184.216.34', family: 4 }],
    'rebind.test': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }],
    'v6local.test': [{ address: '::ffff:127.0.0.1', family: 6 }]
  };
  let calls = 0;
  const check = createHostResolver({
    lookup: async (host) => { calls += 1; if (!table[host]) throw new Error('ENOTFOUND'); return table[host]; }
  });
  assert.equal((await check('public.test')).ok, true);
  assert.equal((await check('public.test')).ok, true);
  assert.equal(calls, 1, 'second lookup should be served from cache');
  assert.equal((await check('rebind.test')).ok, false);
  assert.equal((await check('v6local.test')).ok, false);
  assert.equal((await check('nxdomain.test')).ok, true, 'unresolvable hosts pass through');
  assert.equal((await check('localhost')).ok, false);
  assert.equal((await check('127.0.0.1')).ok, false);
  assert.equal((await check('8.8.8.8')).ok, true);
});
