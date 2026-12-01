// Who may use the local workspace without the hosted proxy: this computer, plus a container's own bridge when asked.
import ipaddr from "ipaddr.js";

export function trustedPeer(address, { privatePeers = false } = {}) {
  if (!address || !ipaddr.isValid(address)) return false;
  const range = ipaddr.process(address).range(); // reads ::ffff:127.0.0.1 as IPv4
  return range === "loopback" || (privatePeers && (range === "private" || range === "uniqueLocal"));
}
