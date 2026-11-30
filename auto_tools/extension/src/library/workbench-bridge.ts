import { LIBRARY_BRIDGE_CHANNEL } from '@shared/aliexpress-library';
import { validLibraryJobId } from './protocol.js';

// This isolated-world bridge does not accept content snapshots, URLs, scripts, or arbitrary commands.
window.addEventListener('message', event => {
  if (event.source !== window || event.origin !== location.origin || window.top !== window) return;
  const message = event.data;
  if (message?.channel !== LIBRARY_BRIDGE_CHANNEL || message.direction !== 'request'
    || typeof message.requestId !== 'string' || message.requestId.length > 100
    || !['PING', 'CREATE'].includes(message.type)) return;
  if (message.type === 'CREATE' && !validLibraryJobId(message.jobId)) return;
  void chrome.runtime.sendMessage(message.type === 'PING'
    ? { type: 'ERP_LIBRARY_PING' }
    : { type: 'ERP_LIBRARY_CREATE', jobId: message.jobId })
    .then(response => window.postMessage({
      channel: LIBRARY_BRIDGE_CHANNEL, direction: 'response', requestId: message.requestId,
      ok: response?.ok === true, ...(response?.error ? { error: String(response.error) } : {}),
      ...(response?.version ? { version: String(response.version) } : {}),
    }, location.origin))
    .catch(error => window.postMessage({
      channel: LIBRARY_BRIDGE_CHANNEL, direction: 'response', requestId: message.requestId,
      ok: false, error: error instanceof Error ? error.message : '扩展连接已断开，请刷新工作台',
    }, location.origin));
});
