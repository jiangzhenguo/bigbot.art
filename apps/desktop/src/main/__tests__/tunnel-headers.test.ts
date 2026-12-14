/** 隧道客户端请求头白名单：MCP Bearer 必须到达本机服务，密钥/转发头必须由本进程重写。 */
import { describe, expect, it } from 'vitest';
import { buildLocalHeaders } from '../remote/tunnel-client';

describe('隧道请求头透传', () => {
  it('透传 authorization/mcp-protocol-version，拒绝伪造密钥与转发头', () => {
    const headers = buildLocalHeaders(
      {
        headers: {
          host: 'bigbot.art',
          authorization: 'Bearer remote-pass',
          'mcp-protocol-version': '2025-11-25',
          'mcp-session-id': 'session-1',
          cookie: 'bba_session=abc',
          'content-type': 'application/json',
          'x-bba-tunnel-secret': 'spoof',
          'x-bba-client-ip': '1.2.3.4',
          'x-forwarded-proto': 'https',
          'x-forwarded-for': '1.2.3.4',
          'x-custom-header': 'not-forwarded',
        },
        clientIp: '100.64.1.2',
        scheme: 'https',
      },
      'real-process-secret',
    );

    expect(headers.authorization).toBe('Bearer remote-pass');
    expect(headers['mcp-protocol-version']).toBe('2025-11-25');
    expect(headers['mcp-session-id']).toBe('session-1');
    expect(headers.cookie).toBe('bba_session=abc');
    expect(headers['content-type']).toBe('application/json');
    expect(headers.host).toBe('bigbot.art');

    expect(headers['x-bba-tunnel-secret']).toBe('real-process-secret');
    expect(headers['x-bba-client-ip']).toBe('100.64.1.2');
    expect(headers['x-forwarded-proto']).toBe('https');
    expect(headers['x-forwarded-for']).toBeUndefined();
    expect(headers['x-custom-header']).toBeUndefined();
  });
});
