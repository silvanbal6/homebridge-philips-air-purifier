// Limit the decoded stream, including when Content-Length is absent or compressed.
const maxBytes = 64 * 1024;

export async function readResponse(response: Response): Promise<string> {
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error(response.ok ? 'Device response too large' : 'HTTP ' + response.status);
  }
  if (!response.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw Error('Device response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}
