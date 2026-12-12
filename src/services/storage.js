import fs from 'node:fs/promises';
import path from 'node:path';
import { v2 as cloudinary } from 'cloudinary';
import sharp from 'sharp';
import { settings } from '../config.js';
import { BadRequestError, IntegrationNotConfiguredError } from '../core/errors.js';
import { logger } from '../core/logger.js';
import { uuid } from '../core/util.js';
import { DriverDocument } from '../models/index.js';

export const ALLOWED_MIME = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
const EXTENSION = { jpeg: '.jpg', png: '.png', webp: '.webp' };
const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1800;

function configureCloudinary() {
  if (!(settings.cloudinary_cloud_name && settings.cloudinary_api_key && settings.cloudinary_api_secret)) {
    throw new IntegrationNotConfiguredError(
      'Image storage is not configured. Set DAK_CLOUDINARY_* environment variables.',
    );
  }
  cloudinary.config({
    cloud_name: settings.cloudinary_cloud_name,
    api_key: settings.cloudinary_api_key,
    api_secret: settings.cloudinary_api_secret,
    secure: true,
  });
}

/**
 * Validate and re-encode an upload: bounded size, real image content (not just
 * the declared MIME type), EXIF/GPS metadata stripped, orientation applied,
 * longest edge capped at 1800px. Returns { buffer, format }.
 */
export async function compressImage(data, declaredMime) {
  if (!ALLOWED_MIME[declaredMime]) {
    throw new BadRequestError('Only JPEG, PNG and WebP images are accepted');
  }
  if (!data || data.length === 0 || data.length > MAX_UPLOAD_BYTES) {
    throw new BadRequestError('Image must be between 1 byte and 10 MB');
  }
  try {
    const { format } = await sharp(data).metadata();
    if (!EXTENSION[format]) throw new Error('unsupported format');
    let pipeline = sharp(data)
      .rotate()
      .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true });
    if (format === 'png') pipeline = pipeline.png({ compressionLevel: 9 });
    else if (format === 'webp') pipeline = pipeline.webp({ quality: 82 });
    else pipeline = pipeline.jpeg({ quality: 82, mozjpeg: true });
    return { buffer: await pipeline.toBuffer(), format };
  } catch {
    throw new BadRequestError('Uploaded file is not a valid image');
  }
}

/** Persist a validated image. Returns [storage_key, public_or_signed_url, size_bytes]. */
export async function storeImage({ buffer, format }, category) {
  const publicId = uuid().replaceAll('-', '');

  if (settings.storage_backend === 'cloudinary') {
    configureCloudinary();
    const result = await new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream(
          {
            public_id: publicId,
            folder: `dindigul-auto-karan/${category}`,
            resource_type: 'image',
            overwrite: true,
            invalidate: true,
          },
          (error, uploaded) => (error ? reject(error) : resolve(uploaded)),
        )
        .end(buffer);
    });
    return [result.public_id, result.secure_url, buffer.length];
  }

  if (settings.app_env === 'production') {
    throw new IntegrationNotConfiguredError(
      'Local image storage is not allowed in production. Configure Cloudinary.',
    );
  }
  const root = path.resolve(settings.upload_dir);
  await fs.mkdir(path.join(root, category), { recursive: true });
  const relative = `${category}/${publicId}${EXTENSION[format]}`;
  await fs.writeFile(path.join(root, relative), buffer);
  return [relative, `/uploads/${relative}`, buffer.length];
}

export async function saveImage(data, mime, category) {
  return storeImage(await compressImage(data, mime), category);
}

export function signedUrl(storage_key) {
  if (settings.storage_backend === 'cloudinary') {
    configureCloudinary();
    return cloudinary.utils.private_download_url(storage_key, 'image', {
      expires_at: Math.floor(Date.now() / 1000) + 300,
    });
  }
  if (settings.app_env === 'production') {
    throw new IntegrationNotConfiguredError('Private file serving requires cloud storage in production');
  }
  return `/uploads/${storage_key}`;
}

export async function deleteImage(storage_key) {
  if (settings.storage_backend === 'cloudinary') {
    configureCloudinary();
    await cloudinary.uploader.destroy(storage_key);
    return;
  }
  const root = path.resolve(settings.upload_dir);
  const target = path.resolve(root, storage_key);
  // Never delete outside the upload root, whatever the stored key says.
  if (!target.startsWith(root + path.sep)) return;
  await fs.rm(target, { force: true });
}

/** Create or replace a driver's document of one type from an already-validated image. */
export async function saveDriverDocument(driver_id, document_type, prepared, filename) {
  const existing = await DriverDocument.findOne({ driver_id, document_type });
  const [key, , size] = await storeImage(prepared, 'driver-documents');
  const mime_type = MIME_BY_FORMAT[prepared.format];
  if (existing) {
    try {
      await deleteImage(existing.storage_key);
    } catch (error) {
      logger.warn('Old document cleanup failed', { error: error.message });
    }
    existing.set({
      storage_key: key,
      file_name: filename,
      mime_type,
      size_bytes: size,
      verified_at: null,
    });
    return existing.save();
  }
  return DriverDocument.create({
    driver_id,
    document_type,
    storage_key: key,
    file_name: filename,
    mime_type,
    size_bytes: size,
  });
}
