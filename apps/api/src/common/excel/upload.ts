import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface.js';
import { EXCEL_IMPORT_MODES, type ExcelImportMode } from '@vpm/shared';
import type {} from 'multer';
import { z } from 'zod';
import { ApiError } from '../errors.js';

export const EXCEL_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

// ZIP bomb / archive safety limits (Sol 1).
export const ZIP_MAX_ENTRIES = 200;
export const ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB
export const ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB

const XLSX_MAGIC_BYTES = [0x50, 0x4b, 0x03, 0x04] as const;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_HEADER_SIGNATURE = 0x02014b50;
const ZIP_EOCD_MIN_SIZE = 22;
const ZIP_MAX_COMMENT_LENGTH = 65_535;
const ZIP_CD_FIXED_SIZE = 46;
const ZIP_ENCRYPTED_FLAG_MASK = 0x0001;
const ZIP64_EXTRA_HEADER_ID = 0x0001;

// Omitting `storage` uses Multer's default in-memory storage (Buffer on `file.buffer`).
// Multipart limits per Sol 5: files <= 1, fields <= 5, parts <= 6, fieldSize <= 1024, fileSize <= 10 MB.
export const EXCEL_UPLOAD_MULTER_OPTIONS: MulterOptions = {
  limits: {
    files: 1,
    fields: 5,
    parts: 6,
    fieldSize: 1024,
    fileSize: EXCEL_MAX_FILE_SIZE_BYTES,
  },
};

const multipartBooleanSchema = z.preprocess((val) => {
  if (val === 'true' || val === true) {
    return true;
  }
  if (val === 'false' || val === false) {
    return false;
  }
  return val;
}, z.boolean());

export const baseImportFormSchema = z.strictObject({
  mode: z.enum(EXCEL_IMPORT_MODES),
  dry_run: multipartBooleanSchema,
});

export type BaseImportForm = {
  mode: ExcelImportMode;
  dry_run: boolean;
};

export const equipmentImportFormSchema = z.strictObject({
  mode: z.enum(EXCEL_IMPORT_MODES),
  dry_run: multipartBooleanSchema,
  create_missing_branches: multipartBooleanSchema.optional().default(false),
});

export type EquipmentImportForm = {
  mode: ExcelImportMode;
  dry_run: boolean;
  create_missing_branches: boolean;
};

function hasZip64ExtraField(buf: Buffer, extraStart: number, extraLen: number): boolean {
  let pos = extraStart;
  const end = extraStart + extraLen;
  while (pos + 4 <= end) {
    const headerId = buf.readUInt16LE(pos);
    const dataSize = buf.readUInt16LE(pos + 2);
    if (pos + 4 + dataSize > end) {
      // Malformed extra field
      return true;
    }
    if (headerId === ZIP64_EXTRA_HEADER_ID) {
      return true;
    }
    pos += 4 + dataSize;
  }
  return false;
}

/**
 * Inspects a ZIP archive's End of Central Directory (EOCD) and Central Directory entries
 * directly on the Buffer before handing it to `read-excel-file`, mitigating ZIP bombs,
 * excessive entry counts, encrypted archives, and malformed EOCD structures.
 */
export function assertSafeZipArchive(buf: Buffer): void {
  if (buf.length < ZIP_EOCD_MIN_SIZE) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP archive: file too small');
  }

  const minPos = Math.max(0, buf.length - ZIP_EOCD_MIN_SIZE - ZIP_MAX_COMMENT_LENGTH);
  let eocdPos = -1;
  for (let pos = buf.length - ZIP_EOCD_MIN_SIZE; pos >= minPos; pos -= 1) {
    if (buf.readUInt32LE(pos) === ZIP_EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + ZIP_EOCD_MIN_SIZE + commentLen === buf.length) {
        eocdPos = pos;
        break;
      }
    }
  }

  if (eocdPos === -1) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP archive: missing or corrupt EOCD');
  }

  const diskNumber = buf.readUInt16LE(eocdPos + 4);
  const cdStartDisk = buf.readUInt16LE(eocdPos + 6);
  const entriesOnDisk = buf.readUInt16LE(eocdPos + 8);
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (
    diskNumber !== 0 ||
    cdStartDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid or unsupported ZIP archive structure');
  }

  if (totalEntries === 0 || totalEntries > ZIP_MAX_ENTRIES) {
    throw new ApiError(
      400,
      'VALIDATION_FAILED',
      `ZIP archive entry count must be between 1 and ${ZIP_MAX_ENTRIES}`,
    );
  }

  if (cdOffset + cdSize > eocdPos) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP central directory bounds');
  }

  const cdEnd = cdOffset + cdSize;
  let offset = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (offset + ZIP_CD_FIXED_SIZE > cdEnd) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Truncated ZIP central directory entry');
    }

    if (buf.readUInt32LE(offset) !== ZIP_CD_HEADER_SIGNATURE) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP central directory entry signature');
    }

    const flags = buf.readUInt16LE(offset + 8);
    if ((flags & ZIP_ENCRYPTED_FLAG_MASK) !== 0) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Encrypted ZIP entries are not allowed');
    }

    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const fileNameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);

    const entryEnd = offset + ZIP_CD_FIXED_SIZE + fileNameLen + extraLen + commentLen;
    if (entryEnd > cdEnd) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP central directory entry length');
    }

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      (extraLen > 0 && hasZip64ExtraField(buf, offset + ZIP_CD_FIXED_SIZE + fileNameLen, extraLen))
    ) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'ZIP64 archives are not allowed');
    }

    if (uncompressedSize > ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `ZIP entry exceeds maximum uncompressed size of ${ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES} bytes`,
      );
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `ZIP archive exceeds maximum total uncompressed size of ${ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES} bytes`,
      );
    }

    offset = entryEnd;
  }

  if (offset !== cdEnd) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid ZIP central directory size mismatch');
  }
}

export function assertValidXlsxFile(file: Express.Multer.File | undefined): Express.Multer.File {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Excel (.xlsx) file is required');
  }

  if (file.size > EXCEL_MAX_FILE_SIZE_BYTES || file.buffer.length > EXCEL_MAX_FILE_SIZE_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'File exceeds maximum allowed size of 10 MB');
  }

  const originalName = (file.originalname ?? '').trim().toLowerCase();
  if (!originalName.endsWith('.xlsx')) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Only .xlsx files are accepted');
  }

  if (
    file.buffer.length < 4 ||
    file.buffer[0] !== XLSX_MAGIC_BYTES[0] ||
    file.buffer[1] !== XLSX_MAGIC_BYTES[1] ||
    file.buffer[2] !== XLSX_MAGIC_BYTES[2] ||
    file.buffer[3] !== XLSX_MAGIC_BYTES[3]
  ) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid .xlsx file signature');
  }

  assertSafeZipArchive(file.buffer);

  return file;
}
