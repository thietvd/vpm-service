import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface.js';
import { EXCEL_IMPORT_MODES, type ExcelImportMode } from '@vpm/shared';
import type {} from 'multer';
import { z } from 'zod';
import { ApiError } from '../errors.js';

export const EXCEL_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const XLSX_MAGIC_BYTES = [0x50, 0x4b, 0x03, 0x04] as const;

// Omitting `storage` uses Multer's default in-memory storage (Buffer on `file.buffer`).
export const EXCEL_UPLOAD_MULTER_OPTIONS: MulterOptions = {
  limits: {
    fileSize: EXCEL_MAX_FILE_SIZE_BYTES,
    files: 1,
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

  return file;
}
