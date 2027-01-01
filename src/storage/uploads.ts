import type {} from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import sharp, { type Sharp } from 'sharp';

import { AppError } from '../errors/app-error.js';

export interface ProcessedFile {
  body: Buffer;
  contentType: string;
  extension: string;
}

const acceptedImageFormats = new Set(['jpeg', 'png', 'webp']);
// Phone cameras top out well below this. Larger images are rejected before
// decoding so one upload cannot exhaust the server's memory.
const maximumInputPixels = 40_000_000;

// Reads exactly one file from a multipart/form-data request.
export async function readSingleUpload(
  request: FastifyRequest,
  fieldName: string,
  maximumBytes: number,
): Promise<Buffer> {
  if (!request.isMultipart()) {
    throw new AppError(
      415,
      'UPLOAD_REQUIRED',
      `Send the file as multipart/form-data in the "${fieldName}" field.`,
    );
  }
  const file = await request.file({ limits: { fileSize: maximumBytes } });
  if (!file || file.fieldname !== fieldName) {
    throw new AppError(
      400,
      'UPLOAD_MISSING',
      `Send the file in the "${fieldName}" field.`,
    );
  }
  try {
    return await file.toBuffer();
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'FST_REQ_FILE_TOO_LARGE'
    ) {
      throw new AppError(
        413,
        'UPLOAD_TOO_LARGE',
        `The file must be ${maximumBytes / (1024 * 1024)} MB or smaller.`,
      );
    }
    throw error;
  }
}

export interface FieldsAndFile {
  fields: Map<string, string>;
  file: Buffer;
}

export interface FieldsAndFileOptions {
  // Each must arrive exactly once, in any order, before the file.
  fieldNames: readonly string[];
  fileField: string;
  maximumFileBytes: number;
  maximumFieldBytes: number;
  invalid: () => AppError;
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;
}

const invalidMultipartCodes = new Set([
  'FST_FIELDS_LIMIT',
  'FST_FILES_LIMIT',
  'FST_PARTS_LIMIT',
  'FST_INVALID_JSON_FIELD_ERROR',
  'FST_PROTO_VIOLATION',
]);

// Reads a few text fields followed by one file. The global multipart limits
// allow a single file and no fields, so the limits here apply to this request
// only. Problems found while parts arrive are recorded and later files are
// still read, but once the parser itself fails nothing more is consumed.
export async function readFieldsAndFile(
  request: FastifyRequest,
  options: FieldsAndFileOptions,
): Promise<FieldsAndFile> {
  if (!request.isMultipart()) {
    throw new AppError(
      415,
      'UPLOAD_REQUIRED',
      `Send the file as multipart/form-data in the "${options.fileField}" field.`,
    );
  }
  const missingFile = () =>
    new AppError(
      400,
      'UPLOAD_MISSING',
      `Send the file in the "${options.fileField}" field.`,
    );
  const fields = new Map<string, string>();
  let file: Buffer | undefined;
  let problem: Error | undefined;
  const parts = request.parts({
    limits: {
      fields: options.fieldNames.length,
      files: 1,
      parts: options.fieldNames.length + 1,
      fieldSize: options.maximumFieldBytes,
      fileSize: options.maximumFileBytes,
    },
  });

  try {
    for await (const part of parts) {
      if (part.type === 'file') {
        // The name and position are known before the body, so they are
        // recorded first and win over a size error while reading it.
        if (!problem) {
          if (part.fieldname !== options.fileField) problem = missingFile();
          else if (file || fields.size < options.fieldNames.length)
            problem = options.invalid();
        }
        const body = await part.toBuffer();
        if (!problem) file = body;
        continue;
      }
      if (problem) continue;
      if (
        file ||
        !options.fieldNames.includes(part.fieldname) ||
        fields.has(part.fieldname) ||
        part.valueTruncated ||
        typeof part.value !== 'string'
      ) {
        problem = options.invalid();
        continue;
      }
      fields.set(part.fieldname, part.value);
    }
  } catch (error) {
    if (problem) throw problem;
    const code = errorCode(error);
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new AppError(
        413,
        'UPLOAD_TOO_LARGE',
        `The file must be ${options.maximumFileBytes / (1024 * 1024)} MB or smaller.`,
      );
    }
    if (typeof code === 'string' && invalidMultipartCodes.has(code)) {
      throw options.invalid();
    }
    throw error;
  }
  if (problem) throw problem;
  if (!file) throw missingFile();
  if (fields.size < options.fieldNames.length) throw options.invalid();
  return { fields, file };
}

async function decodeImage(body: Buffer) {
  try {
    const image = sharp(body, {
      limitInputPixels: maximumInputPixels,
      failOn: 'error',
    });
    const metadata = await image.metadata();
    return metadata.format && acceptedImageFormats.has(metadata.format)
      ? image
      : null;
  } catch {
    return null;
  }
}

// Re-encoding drops all metadata, including the GPS location phones embed in
// photos, and anything else hidden in the original file.
async function reencode(
  body: Buffer,
  transform: (image: Sharp) => Sharp,
): Promise<Buffer | null> {
  const image = await decodeImage(body);
  if (!image) return null;
  try {
    return await transform(image.rotate()).webp({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

export async function processProfilePhoto(
  body: Buffer,
): Promise<ProcessedFile> {
  const output = await reencode(body, (image) =>
    image.resize(512, 512, { fit: 'cover' }),
  );
  if (!output) {
    throw new AppError(
      415,
      'UNSUPPORTED_IMAGE',
      'Upload a JPEG, PNG, or WebP image.',
    );
  }
  return { body: output, contentType: 'image/webp', extension: 'webp' };
}

export async function processCommunityCover(
  body: Buffer,
): Promise<ProcessedFile> {
  const output = await reencode(body, (image) =>
    image.resize(1600, 900, { fit: 'cover', position: 'centre' }),
  );
  if (!output) {
    throw new AppError(
      415,
      'UNSUPPORTED_IMAGE',
      'Upload a JPEG, PNG, or WebP image.',
    );
  }
  return { body: output, contentType: 'image/webp', extension: 'webp' };
}

export async function processPostImage(
  body: Buffer,
): Promise<ProcessedFile & { width: number; height: number }> {
  const output = await reencode(body, (image) =>
    image.resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }),
  );
  if (!output) {
    throw new AppError(
      415,
      'UNSUPPORTED_IMAGE',
      'Upload a JPEG, PNG, or WebP image.',
    );
  }
  const { width, height } = await sharp(output).metadata();
  return {
    body: output,
    contentType: 'image/webp',
    extension: 'webp',
    width,
    height,
  };
}

export async function processReceipt(body: Buffer): Promise<ProcessedFile> {
  if (body.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { body, contentType: 'application/pdf', extension: 'pdf' };
  }
  const output = await reencode(body, (image) =>
    image.resize(2000, 2000, { fit: 'inside', withoutEnlargement: true }),
  );
  if (!output) {
    throw new AppError(
      415,
      'UNSUPPORTED_RECEIPT',
      'Upload a JPEG, PNG, or WebP image, or a PDF.',
    );
  }
  return { body: output, contentType: 'image/webp', extension: 'webp' };
}
