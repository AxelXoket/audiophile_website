'use strict';
const {syncBuiltinESMExports} = require('node:module');
const net = require('node:net');
const tls = require('node:tls');
const udp = require('node:dgram');
const dns = require('node:dns');
function deny() { throw new Error('The unit suite accepts no sockets'); }
for (const client of [require('node:http'),require('node:https')]) client.get = client.request = deny;
net.createConnection = net.connect = net.Socket.prototype.connect = tls.connect = deny;
udp.Socket.prototype.send = udp.Socket.prototype.connect = udp.Socket.prototype.bind = deny;
for (const resolver of [dns,dns.promises,dns.Resolver.prototype,dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(resolver)) {
    if (/^(?:resolve|lookup|reverse)/.test(key)) resolver[key]=deny;
  }
}
globalThis.fetch = deny;
syncBuiltinESMExports();
