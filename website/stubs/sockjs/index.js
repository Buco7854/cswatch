// webpack-dev-server lists sockjs as a dependency but loads it only for its optional SockJS
// transport. The docs dev server uses WebSocket, so the unmaintained SockJS chain is left out.
throw new Error('The SockJS transport is not available in the cswatch docs site; use WebSocket.');
