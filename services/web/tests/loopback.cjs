"use strict";
const net = require("node:net");
const dns = require("node:dns");
const udp = require("node:dgram");
const { syncBuiltinESMExports } = require("node:module");
const origin = new URL(process.env.BFF_ORIGIN);
const blocked = () => { throw new Error("Blocked test destination"); };
if (origin.hostname !== "127.0.0.1" || origin.protocol !== "https:" || !origin.port) blocked();
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [dest, host] = Array.isArray(args[0]) ? args[0] : args;
  const target = typeof dest === "object" ? dest : { port: dest, host };
  if (target.host !== origin.hostname || String(target.port) !== origin.port || target.path) blocked();
  return connect.apply(this, args);
};
const numeric = dns.lookup;
for (const resolver of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(resolver)) {
    if (/^(?:lookup|resolve|reverse)/.test(key)) resolver[key] = blocked;
  }
}
dns.lookup = (name, ...args) => name === origin.hostname ? numeric(name, ...args) : blocked();
udp.Socket.prototype.send = udp.Socket.prototype.connect = udp.Socket.prototype.bind = blocked;
syncBuiltinESMExports();
const assert = require("node:assert/strict");
assert.throws(() => net.connect(1, "127.0.0.1"), /Blocked test/);
assert.throws(() => net.connect(443, "192.0.2.1"), /Blocked test/);
assert.throws(() => dns.lookup("example.invalid", () => {}), /Blocked test/);
assert.throws(() => udp.createSocket("udp4").send("x", 1, "192.0.2.1"), /Blocked test/);
