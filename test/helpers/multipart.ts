import { randomUUID } from 'node:crypto';

// Builds a multipart/form-data body with one file part for app.inject().
export function multipartFile(
  field: string,
  content: Buffer,
  contentType: string,
  filename = 'upload',
) {
  const boundary = `----travelbuddy${randomUUID()}`;
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

export type Part =
  | { name: string; value: string; contentType?: string }
  | { name: string; file: Buffer; contentType?: string };

// Builds a multipart body with any mix of text fields and files, in order.
export function multipartParts(parts: Part[]) {
  const boundary = `----travelbuddy${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if ('file' in part) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="upload"\r\nContent-Type: ${part.contentType ?? 'image/jpeg'}\r\n\r\n`,
        ),
        part.file,
        Buffer.from('\r\n'),
      );
    } else {
      const type = part.contentType
        ? `Content-Type: ${part.contentType}\r\n`
        : '';
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n${type}\r\n${part.value}\r\n`,
        ),
      );
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(chunks),
  };
}
