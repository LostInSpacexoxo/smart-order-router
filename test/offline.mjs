import { Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

// HTTP(S), fetch, WebSockets and the SDKs all use TCP sockets in Node.
Socket.prototype.connect = function () {
  throw new Error('TCP disabled in offline suite');
};
syncBuiltinESMExports();
